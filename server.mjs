import { createServer } from "node:http";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ssh2 from "ssh2";

const { Client } = ssh2;
const ROOT = dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT || 4173);
const MAX_BODY_BYTES = 256 * 1024;
const MAX_COMMAND_OUTPUT_BYTES = 2 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 15_000;
const CONNECTIONS_FILE = process.env.LOGHARBOR_DATA_FILE
  ? resolve(process.env.LOGHARBOR_DATA_FILE)
  : resolve(ROOT, "data", "connections.json");
const SAFE_ID = /^[a-zA-Z0-9_-]{1,80}$/;
const SAFE_HOST = /^[a-zA-Z0-9.-]{1,253}$/;
const SAFE_USER = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_K8S_NAME = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const SAFE_QUERY = /^[\p{L}\p{N}._-]{0,100}$/u;
const STATIC_FILES = new Set(["index.html", "styles.css", "app.js", "logs.html", "logs.css", "logs.js", "preview.png"]);
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".png": "image/png",
};

const connections = new Map();
let persistQueue = Promise.resolve();

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function assertValue(value, label, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new ApiError(400, "INVALID_INPUT", `${label} 格式不正确`);
  }
  return value;
}

export function validateNamespace(value) {
  return assertValue(value, "Namespace", SAFE_K8S_NAME);
}

export function validatePodName(value) {
  return assertValue(value, "Pod 名称", SAFE_K8S_NAME);
}

export function validateQuery(value = "") {
  return assertValue(value, "查询关键词", SAFE_QUERY);
}

export function parseKubectlPods(output) {
  return String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const columns = line.split(/\s+/);
      if (columns.length < 5) return null;
      return {
        name: columns[0],
        ready: columns[1],
        status: columns[2],
        restarts: Number.parseInt(columns[3], 10) || 0,
        age: columns.at(-1),
      };
    })
    .filter(Boolean);
}

export function filterWorkloads(items, query = "", status = "all") {
  const normalizedQuery = query.toLowerCase();
  return items.filter((item) => {
    const matchesQuery = !normalizedQuery || item.name.toLowerCase().includes(normalizedQuery);
    const matchesStatus = status === "all" || item.status === status;
    return matchesQuery && matchesStatus;
  });
}

export function buildPodCommand(namespace) {
  return `kubectl get pod -n ${validateNamespace(namespace)} --no-headers`;
}

export function buildNamespaceCommand() {
  return "kubectl get namespace -o custom-columns=:metadata.name --no-headers";
}

export function buildLogCommand(namespace, podName, tail = 500) {
  const safeTail = Math.max(1, Math.min(500, Number(tail) || 500));
  return `kubectl logs -f -n ${validateNamespace(namespace)} ${validatePodName(podName)} --tail ${safeTail}`;
}

export function normalizeHistoryTail(tail = 1000) {
  return Math.max(500, Math.min(5000, Number.parseInt(tail, 10) || 1000));
}

export function buildLogHistoryCommand(namespace, podName, tail = 1000) {
  return `kubectl logs -n ${validateNamespace(namespace)} ${validatePodName(podName)} --tail ${normalizeHistoryTail(tail)}`;
}

export function buildResourceMetricsCommand(runtime, namespace, podName) {
  const pod = validatePodName(podName);
  if (runtime === "docker") {
    return `docker stats --no-stream --format "{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}" ${pod}`;
  }
  if (runtime !== "k8s") throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
  return `kubectl top pod -n ${validateNamespace(namespace)} ${pod} --no-headers`;
}

export function buildGcMetricsCommand(runtime, namespace, podName) {
  const pod = validatePodName(podName);
  if (runtime === "docker") return `docker exec ${pod} jstat -gcutil 1`;
  if (runtime !== "k8s") throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
  return `kubectl exec -n ${validateNamespace(namespace)} ${pod} -- jstat -gcutil 1`;
}

export function parseCpuMillicores(value) {
  const token = String(value || "").trim();
  const number = Number.parseFloat(token);
  if (!Number.isFinite(number)) return null;
  if (token.endsWith("n")) return number / 1_000_000;
  if (token.endsWith("u")) return number / 1_000;
  if (token.endsWith("m")) return number;
  if (token.endsWith("%")) return number * 10;
  return number * 1000;
}

export function parseMemoryBytes(value) {
  const token = String(value || "").trim();
  const match = token.match(/^([\d.]+)\s*([kmgtpe]?i?b?)?$/i);
  if (!match) return null;
  const number = Number.parseFloat(match[1]);
  if (!Number.isFinite(number)) return null;
  const unit = (match[2] || "").toLowerCase();
  const binaryPower = { "": 0, b: 0, k: 1, kb: 1, ki: 1, kib: 1, m: 2, mb: 2, mi: 2, mib: 2, g: 3, gb: 3, gi: 3, gib: 3, t: 4, tb: 4, ti: 4, tib: 4, p: 5, pb: 5, pi: 5, pib: 5, e: 6, eb: 6, ei: 6, eib: 6 }[unit];
  if (binaryPower === undefined) return null;
  const base = unit.includes("i") ? 1024 : 1000;
  return number * (base ** binaryPower);
}

export function parseResourceMetrics(output, runtime = "k8s") {
  const line = String(output).split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  if (!line) return null;
  if (runtime === "docker") {
    const [name, cpuToken, memoryUsage = "", memoryPercentToken = ""] = line.split("\t");
    const [memoryToken, memoryLimitToken = ""] = memoryUsage.split("/").map((item) => item.trim());
    const cpuPercent = Number.parseFloat(cpuToken);
    const memoryPercent = Number.parseFloat(memoryPercentToken);
    return {
      name,
      cpuMillicores: parseCpuMillicores(cpuToken),
      cpuPercent: Number.isFinite(cpuPercent) ? cpuPercent : null,
      memoryBytes: parseMemoryBytes(memoryToken),
      memoryLimitBytes: parseMemoryBytes(memoryLimitToken),
      memoryPercent: Number.isFinite(memoryPercent) ? memoryPercent : null,
      rawCpu: cpuToken,
      rawMemory: memoryToken,
    };
  }
  const [name, cpuToken, memoryToken] = line.split(/\s+/);
  if (!name || !cpuToken || !memoryToken) return null;
  return {
    name,
    cpuMillicores: parseCpuMillicores(cpuToken),
    cpuPercent: null,
    memoryBytes: parseMemoryBytes(memoryToken),
    memoryLimitBytes: null,
    memoryPercent: null,
    rawCpu: cpuToken,
    rawMemory: memoryToken,
  };
}

export function parseJstatGc(output) {
  const lines = String(output).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headerIndex = lines.findIndex((line) => {
    const columns = line.split(/\s+/);
    return columns.includes("YGC") && columns.includes("FGC") && columns.includes("GCT");
  });
  if (headerIndex < 0 || !lines[headerIndex + 1]) return null;
  const headers = lines[headerIndex].split(/\s+/);
  const values = lines[headerIndex + 1].split(/\s+/);
  const metrics = Object.fromEntries(headers.map((header, index) => {
    const value = Number.parseFloat(values[index]);
    return [header, Number.isFinite(value) ? value : null];
  }));
  return {
    edenPercent: metrics.E ?? null,
    oldPercent: metrics.O ?? null,
    metaspacePercent: metrics.M ?? null,
    compressedClassPercent: metrics.CCS ?? null,
    youngCollections: metrics.YGC ?? null,
    youngSeconds: metrics.YGCT ?? null,
    fullCollections: metrics.FGC ?? null,
    fullSeconds: metrics.FGCT ?? null,
    concurrentCollections: metrics.CGC ?? null,
    concurrentSeconds: metrics.CGCT ?? null,
    totalSeconds: metrics.GCT ?? null,
  };
}

export function parseNamespaceNames(output) {
  return [...new Set(String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => SAFE_K8S_NAME.test(line)))];
}

function parseLogLines(output, kind = "stdout") {
  const lines = String(output).replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => ({ kind, line }));
}

function parseDockerRows(output) {
  return String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [name, status = "Unknown", age = "—"] = line.split("\t");
      return { name, ready: status.startsWith("Up") ? "healthy" : "—", status: status.startsWith("Up") ? "Running" : "Failed", restarts: 0, age };
    });
}

function sanitizeError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n]+/g, " ").slice(0, 500);
}

function publicConnection(record) {
  return {
    id: record.id,
    directoryId: record.config.directoryId,
    name: record.config.name,
    host: record.config.host,
    port: record.config.port,
    username: record.config.username,
    authType: record.config.authType,
    runtime: record.config.runtime,
    space: record.config.space,
    connected: record.connected,
    hasCredential: Boolean(record.config.credential),
    activeLogStreams: record.logStreams.length,
    lastError: record.lastError || null,
  };
}

async function readJsonBody(request) {
  const contentType = request.headers["content-type"] || "";
  if (!contentType.startsWith("application/json")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "请求必须使用 application/json");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new ApiError(413, "BODY_TOO_LARGE", "请求内容过大");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new ApiError(400, "INVALID_JSON", "JSON 格式不正确");
  }
}

async function normalizeConnectionConfig(id, body, existing, { requireCredential = true } = {}) {
  assertValue(id, "连接 ID", SAFE_ID);
  const previous = existing?.config || {};
  const authType = body.authType || previous.authType || "password";
  if (!new Set(["password", "key"]).has(authType)) {
    throw new ApiError(400, "INVALID_AUTH_TYPE", "认证方式只支持 password 或 key");
  }
  const credential = typeof body.credential === "string" && body.credential.length
    ? body.credential
    : previous.credential;
  if (requireCredential && !credential) throw new ApiError(400, "CREDENTIAL_REQUIRED", "请重新输入 SSH 凭据后连接");

  const config = {
    directoryId: assertValue(body.directoryId || previous.directoryId || "production", "目录 ID", SAFE_ID),
    name: String(body.name || previous.name || id).trim().slice(0, 80),
    host: assertValue(body.host || previous.host, "主机地址", SAFE_HOST),
    port: Number(body.port || previous.port || 22),
    username: assertValue(body.username || previous.username, "SSH 用户名", SAFE_USER),
    authType,
    credential: credential || null,
    runtime: body.runtime || previous.runtime || "k8s",
    space: validateNamespace(body.space || previous.space || "dt"),
  };
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new ApiError(400, "INVALID_PORT", "SSH 端口必须在 1 到 65535 之间");
  }
  if (!new Set(["k8s", "docker"]).has(config.runtime)) {
    throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
  }
  return config;
}

export function persistentConnection(record) {
  return {
    id: record.id,
    directoryId: record.config.directoryId,
    name: record.config.name,
    host: record.config.host,
    port: record.config.port,
    username: record.config.username,
    authType: record.config.authType,
    runtime: record.config.runtime,
    space: record.config.space,
  };
}

async function persistConnections() {
  const payload = {
    version: 1,
    connections: [...connections.values()].map(persistentConnection),
  };
  persistQueue = persistQueue.catch(() => {}).then(async () => {
    await mkdir(dirname(CONNECTIONS_FILE), { recursive: true });
    const temporaryFile = `${CONNECTIONS_FILE}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryFile, CONNECTIONS_FILE);
  });
  return persistQueue;
}

async function loadPersistentConnections() {
  let payload;
  try {
    payload = JSON.parse(await readFile(CONNECTIONS_FILE, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw new Error(`无法读取连接配置：${sanitizeError(error)}`);
  }
  for (const saved of Array.isArray(payload.connections) ? payload.connections : []) {
    try {
      const config = await normalizeConnectionConfig(saved.id, saved, null, { requireCredential: false });
      connections.set(saved.id, {
        id: saved.id,
        config,
        trustedHostHash: null,
        logStreams: [],
        lastError: null,
        connected: false,
        client: null,
      });
    } catch (error) {
      console.warn(`已跳过无效连接配置：${sanitizeError(error)}`);
    }
  }
}

async function saveConnectionMetadata(id, body) {
  const existing = connections.get(id);
  if (existing?.connected) throw new ApiError(409, "SSH_CONNECTED", "请先断开 SSH 再修改连接信息");
  const config = await normalizeConnectionConfig(id, body, existing, { requireCredential: false });
  const record = existing || { id, trustedHostHash: null, logStreams: [], lastError: null, connected: false, client: null };
  record.config = config;
  connections.set(id, record);
  return record;
}

async function connectSsh(id, body) {
  const existing = connections.get(id);
  if (existing?.connected) return existing;
  const config = await normalizeConnectionConfig(id, body, existing);
  const record = existing || { id, trustedHostHash: null, logStreams: [], lastError: null };
  record.config = config;
  record.connected = false;
  record.lastError = null;
  if (record.client) record.client.end();

  const sshConfig = {
    host: config.host,
    port: config.port,
    username: config.username,
    readyTimeout: 12_000,
    keepaliveInterval: 10_000,
    keepaliveCountMax: 3,
    hostHash: "sha256",
    hostVerifier(hash) {
      if (record.trustedHostHash && record.trustedHostHash !== hash) return false;
      record.trustedHostHash = hash;
      return true;
    },
  };
  if (config.authType === "password") {
    sshConfig.password = config.credential;
  } else if (config.credential.includes("BEGIN") && config.credential.includes("PRIVATE KEY")) {
    sshConfig.privateKey = config.credential;
  } else {
    try {
      sshConfig.privateKey = await readFile(config.credential, "utf8");
    } catch {
      throw new ApiError(400, "PRIVATE_KEY_NOT_FOUND", "无法读取指定的私钥文件");
    }
  }

  const client = new Client();
  record.client = client;
  connections.set(id, record);
  await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    client.on("ready", () => {
      settled = true;
      record.connected = true;
      record.lastError = null;
      resolvePromise();
    });
    client.on("error", (error) => {
      record.lastError = sanitizeError(error);
      if (!settled) {
        settled = true;
        rejectPromise(new ApiError(502, "SSH_CONNECTION_FAILED", `SSH 连接失败：${record.lastError}`));
      }
    });
    client.on("close", () => {
      record.connected = false;
      record.client = null;
      for (const active of record.logStreams.splice(0)) active.close();
    });
    client.connect(sshConfig);
  });
  return record;
}

function closeConnection(record, remove = false) {
  if (!record) return;
  for (const active of record.logStreams.splice(0)) active.close();
  record.client?.end();
  record.client = null;
  record.connected = false;
  if (remove) connections.delete(record.id);
}

function requireConnectedRecord(id) {
  assertValue(id, "连接 ID", SAFE_ID);
  const record = connections.get(id);
  if (!record) throw new ApiError(404, "CONNECTION_NOT_FOUND", "连接信息不存在，请重新连接");
  if (!record.connected || !record.client) throw new ApiError(409, "SSH_NOT_CONNECTED", "SSH 尚未连接或连接已断开");
  return record;
}

function execRemote(record, command, timeoutMs = COMMAND_TIMEOUT_MS) {
  return new Promise((resolvePromise, rejectPromise) => {
    let finished = false;
    let timer;
    record.client.exec(command, (error, stream) => {
      if (error) return rejectPromise(new ApiError(502, "SSH_EXEC_FAILED", `无法执行远端命令：${sanitizeError(error)}`));
      const stdout = [];
      const stderr = [];
      let outputBytes = 0;
      const finish = (callback) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        callback();
      };
      const collect = (target, chunk) => {
        outputBytes += chunk.length;
        if (outputBytes > MAX_COMMAND_OUTPUT_BYTES) {
          stream.close();
          finish(() => rejectPromise(new ApiError(502, "OUTPUT_TOO_LARGE", "远端命令输出超过 2 MiB 限制")));
          return;
        }
        target.push(chunk);
      };
      stream.on("data", (chunk) => collect(stdout, chunk));
      stream.stderr.on("data", (chunk) => collect(stderr, chunk));
      stream.on("close", (code) => finish(() => {
        const out = Buffer.concat(stdout).toString("utf8");
        const err = Buffer.concat(stderr).toString("utf8").trim();
        if (code && code !== 0) {
          rejectPromise(new ApiError(502, "REMOTE_COMMAND_FAILED", err || `远端命令退出码：${code}`));
        } else {
          resolvePromise({ stdout: out, stderr: err });
        }
      }));
      timer = setTimeout(() => {
        stream.close();
        finish(() => rejectPromise(new ApiError(504, "REMOTE_COMMAND_TIMEOUT", "远端查询超过 15 秒")));
      }, timeoutMs);
    });
  });
}

function setSecurityHeaders(response) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
}

function assertLocalApiRequest(request) {
  const host = String(request.headers.host || "").toLowerCase();
  const allowedHosts = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
  if (!allowedHosts.has(host)) throw new ApiError(403, "INVALID_HOST", "API 只允许通过本机地址访问");
  const fetchSite = String(request.headers["sec-fetch-site"] || "").toLowerCase();
  if (fetchSite === "cross-site") throw new ApiError(403, "CROSS_SITE_BLOCKED", "已拒绝跨站 API 请求");
  const origin = request.headers.origin;
  if (origin && !new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]).has(origin)) {
    throw new ApiError(403, "INVALID_ORIGIN", "API 请求来源不受信任");
  }
}

function sendJson(response, status, payload) {
  setSecurityHeaders(response);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
}

function sendSse(response, event, payload) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function streamRemoteLogs(request, response, record, runtime, namespace, podName, tail) {
  const command = runtime === "docker"
    ? `docker logs -f --tail ${Math.max(1, Math.min(500, Number(tail) || 500))} ${validatePodName(podName)}`
    : buildLogCommand(namespace, podName, tail);

  setSecurityHeaders(response);
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  sendSse(response, "meta", { command, pod: podName, tail: 500 });

  let clientGone = false;
  let closeActiveStream = null;
  const onClientClose = () => {
    clientGone = true;
    closeActiveStream?.();
  };
  request.once("aborted", onClientClose);
  response.once("close", onClientClose);

  record.client.exec(command, (error, stream) => {
    if (error) {
      if (!response.writableEnded) {
        sendSse(response, "stream-error", { message: `日志命令启动失败：${sanitizeError(error)}` });
        response.end();
      }
      return;
    }

    while (record.logStreams.length >= 2) record.logStreams.shift().close();
    let closed = false;
    let heartbeat;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      try { stream.signal("TERM"); } catch { /* server may not support signals */ }
      try { stream.close(); } catch { /* already closed */ }
      const index = record.logStreams.findIndex((item) => item.close === close);
      if (index >= 0) record.logStreams.splice(index, 1);
      if (!response.writableEnded) response.end();
    };
    closeActiveStream = close;
    record.logStreams.push({ close, podName });
    if (clientGone) {
      close();
      return;
    }

    const buffers = { stdout: "", stderr: "" };
    const writeChunk = (kind, chunk) => {
      buffers[kind] += chunk.toString("utf8");
      const lines = buffers[kind].split(/\r?\n/);
      buffers[kind] = lines.pop() || "";
      for (const line of lines) sendSse(response, "line", { kind, line });
    };
    stream.on("data", (chunk) => writeChunk("stdout", chunk));
    stream.stderr.on("data", (chunk) => writeChunk("stderr", chunk));
    stream.on("close", (code) => {
      for (const [kind, remainder] of Object.entries(buffers)) {
        if (remainder) sendSse(response, "line", { kind, line: remainder });
      }
      sendSse(response, "stream-end", { code: code ?? 0 });
      close();
    });
    stream.on("error", (streamError) => {
      sendSse(response, "stream-error", { message: sanitizeError(streamError) });
      close();
    });
    heartbeat = setInterval(() => response.write(": keepalive\n\n"), 15_000);
  });
}

async function serveStatic(pathname, response) {
  const requested = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  if (!STATIC_FILES.has(requested)) throw new ApiError(404, "NOT_FOUND", "资源不存在");
  const filePath = resolve(ROOT, requested);
  if (!filePath.startsWith(`${ROOT}${sep}`) && filePath !== resolve(ROOT, "index.html")) {
    throw new ApiError(404, "NOT_FOUND", "资源不存在");
  }
  const body = await readFile(filePath);
  setSecurityHeaders(response);
  response.writeHead(200, { "Content-Type": MIME_TYPES[extname(filePath)] || "application/octet-stream", "Cache-Control": "no-cache" });
  response.end(body);
}

export function createLogHarborServer({ persist = false } = {}) {
  return createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || `${HOST}:${PORT}`}`);
    try {
      if (url.pathname.startsWith("/api/")) assertLocalApiRequest(request);
      if (request.method === "GET" && url.pathname === "/api/health") {
        return sendJson(response, 200, { ok: true, mode: "live", connections: connections.size });
      }
      if (request.method === "GET" && url.pathname === "/api/servers") {
        return sendJson(response, 200, { items: [...connections.values()].map(publicConnection) });
      }

      const serverMatch = url.pathname.match(/^\/api\/servers\/([^/]+)$/);
      if (serverMatch && request.method === "PUT") {
        const body = await readJsonBody(request);
        const record = await saveConnectionMetadata(decodeURIComponent(serverMatch[1]), body);
        if (persist) await persistConnections();
        return sendJson(response, 200, { item: publicConnection(record) });
      }

      const connectMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/connect$/);
      if (connectMatch && request.method === "POST") {
        const body = await readJsonBody(request);
        const record = await connectSsh(decodeURIComponent(connectMatch[1]), body);
        if (persist) await persistConnections();
        return sendJson(response, 200, { item: publicConnection(record) });
      }
      if (connectMatch && request.method === "DELETE") {
        const record = connections.get(decodeURIComponent(connectMatch[1]));
        if (!record) throw new ApiError(404, "CONNECTION_NOT_FOUND", "连接信息不存在");
        closeConnection(record, false);
        return sendJson(response, 200, { ok: true });
      }

      if (serverMatch && request.method === "DELETE") {
        const record = connections.get(decodeURIComponent(serverMatch[1]));
        if (!record) throw new ApiError(404, "CONNECTION_NOT_FOUND", "连接信息不存在");
        closeConnection(record, true);
        if (persist) await persistConnections();
        return sendJson(response, 200, { ok: true });
      }

      const spacesMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/spaces$/);
      if (spacesMatch && request.method === "GET") {
        const record = requireConnectedRecord(decodeURIComponent(spacesMatch[1]));
        const runtime = url.searchParams.get("runtime") || record.config.runtime;
        if (!new Set(["k8s", "docker"]).has(runtime)) throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
        if (runtime === "docker") {
          return sendJson(response, 200, { items: [record.config.space || "default"], command: null });
        }
        const command = buildNamespaceCommand();
        const result = await execRemote(record, command);
        const items = parseNamespaceNames(result.stdout);
        return sendJson(response, 200, { items, command, stderr: result.stderr || null });
      }

      const workloadsMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/workloads$/);
      if (workloadsMatch && request.method === "GET") {
        const record = requireConnectedRecord(decodeURIComponent(workloadsMatch[1]));
        const runtime = url.searchParams.get("runtime") || record.config.runtime;
        const namespace = validateNamespace(url.searchParams.get("space") || record.config.space);
        const query = validateQuery(url.searchParams.get("q") || "");
        const status = url.searchParams.get("status") || "all";
        if (!new Set(["all", "Running", "Pending", "Failed", "Succeeded"]).has(status)) {
          throw new ApiError(400, "INVALID_STATUS", "状态筛选值不正确");
        }
        const command = runtime === "docker"
          ? "docker ps --format '{{.Names}}\\t{{.Status}}\\t{{.RunningFor}}'"
          : buildPodCommand(namespace);
        const result = await execRemote(record, command);
        const parsed = runtime === "docker" ? parseDockerRows(result.stdout) : parseKubectlPods(result.stdout);
        const items = filterWorkloads(parsed, query, status);
        return sendJson(response, 200, { items, fetchedAt: new Date().toISOString(), command, stderr: result.stderr || null });
      }

      const historyMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/logs\/history$/);
      if (historyMatch && request.method === "GET") {
        const record = requireConnectedRecord(decodeURIComponent(historyMatch[1]));
        const runtime = url.searchParams.get("runtime") || record.config.runtime;
        if (!new Set(["k8s", "docker"]).has(runtime)) throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
        const namespace = validateNamespace(url.searchParams.get("space") || record.config.space);
        const podName = validatePodName(url.searchParams.get("pod") || "");
        const tail = normalizeHistoryTail(url.searchParams.get("tail"));
        const command = runtime === "docker"
          ? `docker logs --tail ${tail} ${podName}`
          : buildLogHistoryCommand(namespace, podName, tail);
        const result = await execRemote(record, command);
        const items = [
          ...parseLogLines(result.stdout, "stdout"),
          ...(runtime === "docker" ? parseLogLines(result.stderr, "stderr") : []),
        ];
        return sendJson(response, 200, {
          items,
          tail,
          hasMore: items.length >= tail,
          command,
          stderr: runtime === "docker" ? null : (result.stderr || null),
        });
      }

      const metricsMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/metrics$/);
      if (metricsMatch && request.method === "GET") {
        const record = requireConnectedRecord(decodeURIComponent(metricsMatch[1]));
        const runtime = url.searchParams.get("runtime") || record.config.runtime;
        if (!new Set(["k8s", "docker"]).has(runtime)) throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
        const namespace = validateNamespace(url.searchParams.get("space") || record.config.space);
        const podName = validatePodName(url.searchParams.get("pod") || "");
        const resourceCommand = buildResourceMetricsCommand(runtime, namespace, podName);
        const gcCommand = buildGcMetricsCommand(runtime, namespace, podName);
        const [resourceResult, gcResult] = await Promise.allSettled([
          execRemote(record, resourceCommand),
          execRemote(record, gcCommand),
        ]);

        let resource = {
          available: false,
          message: runtime === "k8s"
            ? "CPU / 内存指标不可用，请确认集群已安装 Metrics Server"
            : "CPU / 内存指标不可用，请确认 Docker 守护进程可访问",
        };
        if (resourceResult.status === "fulfilled") {
          const parsed = parseResourceMetrics(resourceResult.value.stdout, runtime);
          resource = parsed
            ? { available: true, ...parsed }
            : { available: false, message: sanitizeError(resourceResult.value.stderr || "无法解析 CPU / 内存指标") };
        } else {
          resource.message = sanitizeError(resourceResult.reason);
        }

        let gc = {
          available: false,
          message: "GC 指标不可用，请确认容器内存在 jstat，且 Java 主进程 PID 为 1",
        };
        if (gcResult.status === "fulfilled") {
          const parsed = parseJstatGc(gcResult.value.stdout);
          gc = parsed
            ? { available: true, ...parsed }
            : { available: false, message: sanitizeError(gcResult.value.stderr || "无法解析 jstat GC 指标") };
        } else {
          gc.message = sanitizeError(gcResult.reason);
        }

        return sendJson(response, 200, {
          pod: podName,
          runtime,
          space: namespace,
          sampledAt: new Date().toISOString(),
          resource,
          gc,
        });
      }

      const logsMatch = url.pathname.match(/^\/api\/servers\/([^/]+)\/logs\/stream$/);
      if (logsMatch && request.method === "GET") {
        const record = requireConnectedRecord(decodeURIComponent(logsMatch[1]));
        const runtime = url.searchParams.get("runtime") || record.config.runtime;
        if (!new Set(["k8s", "docker"]).has(runtime)) throw new ApiError(400, "INVALID_RUNTIME", "运行环境只支持 k8s 或 docker");
        const namespace = validateNamespace(url.searchParams.get("space") || record.config.space);
        const podName = validatePodName(url.searchParams.get("pod") || "");
        return streamRemoteLogs(request, response, record, runtime, namespace, podName, url.searchParams.get("tail") || 500);
      }

      if (url.pathname.startsWith("/api/")) throw new ApiError(404, "NOT_FOUND", "API 不存在");
      if (request.method !== "GET" && request.method !== "HEAD") throw new ApiError(405, "METHOD_NOT_ALLOWED", "请求方法不支持");
      return await serveStatic(url.pathname, response);
    } catch (error) {
      if (response.headersSent) {
        if (!response.writableEnded) response.end();
        return;
      }
      const apiError = error instanceof ApiError ? error : new ApiError(500, "INTERNAL_ERROR", "服务端发生未知错误");
      if (!(error instanceof ApiError)) console.error(error);
      sendJson(response, apiError.status, { error: { code: apiError.code, message: apiError.message } });
    }
  });
}

export async function startServer() {
  await loadPersistentConnections();
  const server = createLogHarborServer({ persist: true });
  server.listen(PORT, HOST, () => {
    console.log(`LogHarbor live server: http://${HOST}:${PORT}`);
  });
  const shutdown = () => {
    for (const record of connections.values()) closeConnection(record, true);
    server.close(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return server;
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) startServer().catch((error) => {
  console.error(error);
  process.exit(1);
});
