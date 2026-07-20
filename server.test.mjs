import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { request as httpRequest } from "node:http";
import ssh2 from "ssh2";
import {
  buildGcMetricsCommand,
  buildLogHistoryCommand,
  buildLogCommand,
  buildNamespaceCommand,
  buildPodCommand,
  buildResourceMetricsCommand,
  createLogHarborServer,
  filterWorkloads,
  normalizeHistoryTail,
  parseCpuMillicores,
  parseJstatGc,
  parseMemoryBytes,
  parseNamespaceNames,
  parseKubectlPods,
  parseResourceMetrics,
  persistentConnection,
  validateNamespace,
  validateQuery,
} from "./server.mjs";

const { Server: SshServer } = ssh2;

const kubectlOutput = `
supcon-agentcustomer-deployment-688c5b8966-fw4qd 1/1 Running 0 63d
supcon-customerseniorvoice-deployment-6f94d99855-llv47 1/1 Running 0 34d
supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd 0/1 Running 0 56m
supcon-hgt-chat-admin-deployment-55db9f9778-x2p4d 1/1 Running 1 8d
`;

test("parses standard kubectl get pod output", () => {
  const pods = parseKubectlPods(kubectlOutput);
  assert.equal(pods.length, 4);
  assert.deepEqual(pods[2], {
    name: "supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd",
    ready: "0/1",
    status: "Running",
    restarts: 0,
    age: "56m",
  });
});

test("filters any live keyword including admin", () => {
  const pods = filterWorkloads(parseKubectlPods(kubectlOutput), "admin", "all");
  assert.equal(pods.length, 1);
  assert.match(pods[0].name, /admin/);
});

test("builds the required safe kubectl commands", () => {
  assert.equal(buildPodCommand("dt"), "kubectl get pod -n dt --no-headers");
  assert.equal(buildNamespaceCommand(), "kubectl get namespace -o custom-columns=:metadata.name --no-headers");
  assert.equal(
    buildLogCommand("dt", "supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd", 500),
    "kubectl logs -f -n dt supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd --tail 500",
  );
  assert.equal(
    buildLogHistoryCommand("dt", "supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd", 1500),
    "kubectl logs -n dt supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd --tail 1500",
  );
  assert.equal(normalizeHistoryTail(99), 500);
  assert.equal(normalizeHistoryTail(9000), 5000);
});

test("parses and deduplicates safe namespace names", () => {
  assert.deepEqual(parseNamespaceNames("dt\nkube-system\ndt\nBAD SPACE\n"), ["dt", "kube-system"]);
});

test("builds safe Pod resource and GC metric commands", () => {
  assert.equal(buildResourceMetricsCommand("k8s", "dt", "admin-a"), "kubectl top pod -n dt admin-a --no-headers");
  assert.equal(buildGcMetricsCommand("k8s", "dt", "admin-a"), "kubectl exec -n dt admin-a -- jstat -gcutil 1");
  assert.equal(
    buildResourceMetricsCommand("docker", "default", "admin-a"),
    "docker stats --no-stream --format \"{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\" admin-a",
  );
  assert.equal(buildGcMetricsCommand("docker", "default", "admin-a"), "docker exec admin-a jstat -gcutil 1");
  assert.throws(() => buildResourceMetricsCommand("k8s", "dt;cat", "admin-a"), /格式不正确/);
  assert.throws(() => buildGcMetricsCommand("k8s", "dt", "admin-a;cat"), /格式不正确/);
});

test("parses kubectl top, docker stats and jstat metrics", () => {
  assert.equal(parseCpuMillicores("125m"), 125);
  assert.equal(parseCpuMillicores("1"), 1000);
  assert.equal(parseCpuMillicores("250000n"), 0.25);
  assert.equal(parseCpuMillicores("12.5%"), 125);
  assert.equal(parseMemoryBytes("512Mi"), 512 * 1024 * 1024);
  assert.equal(parseMemoryBytes("1GiB"), 1024 * 1024 * 1024);
  assert.equal(parseMemoryBytes("500MB"), 500 * 1000 * 1000);

  assert.deepEqual(parseResourceMetrics("admin-a 125m 512Mi\n", "k8s"), {
    name: "admin-a",
    cpuMillicores: 125,
    cpuPercent: null,
    memoryBytes: 512 * 1024 * 1024,
    memoryLimitBytes: null,
    memoryPercent: null,
    rawCpu: "125m",
    rawMemory: "512Mi",
  });
  const docker = parseResourceMetrics("admin-a\t12.5%\t512MiB / 1GiB\t50.0%\n", "docker");
  assert.equal(docker.cpuPercent, 12.5);
  assert.equal(docker.memoryBytes, 512 * 1024 * 1024);
  assert.equal(docker.memoryLimitBytes, 1024 * 1024 * 1024);

  const gc = parseJstatGc(`
S0 S1 E O M CCS YGC YGCT FGC FGCT CGC CGCT GCT
0.00 0.00 45.12 63.40 92.10 88.20 12 0.345 2 0.120 1 0.010 0.475
`);
  assert.equal(gc.edenPercent, 45.12);
  assert.equal(gc.oldPercent, 63.4);
  assert.equal(gc.youngCollections, 12);
  assert.equal(gc.fullCollections, 2);
  assert.equal(gc.totalSeconds, 0.475);
});

test("rejects shell metacharacters", () => {
  assert.throws(() => validateNamespace("dt;rm-rf"), /格式不正确/);
  assert.throws(() => validateQuery("admin|cat"), /格式不正确/);
});

test("persistent connection metadata excludes credentials", () => {
  const saved = persistentConnection({
    id: "saved-server",
    config: {
      directoryId: "production",
      name: "saved",
      host: "10.0.0.8",
      port: 22,
      username: "root",
      authType: "password",
      credential: "must-not-be-saved",
      runtime: "k8s",
      space: "dt",
    },
  });
  assert.equal(saved.host, "10.0.0.8");
  assert.equal("credential" in saved, false);
  assert.doesNotMatch(JSON.stringify(saved), /must-not-be-saved/);
});

function requestJson(port, path, method = "GET", body) {
  return new Promise((resolvePromise, rejectPromise) => {
    const payload = body ? JSON.stringify(body) : null;
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      path,
      method,
      headers: {
        Host: "127.0.0.1:4173",
        Accept: "application/json",
        ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const json = text ? JSON.parse(text) : null;
        if (response.statusCode >= 400) rejectPromise(new Error(`${response.statusCode}: ${text}`));
        else resolvePromise(json);
      });
    });
    request.on("error", rejectPromise);
    if (payload) request.write(payload);
    request.end();
  });
}

function openSse(port, path) {
  return new Promise((resolvePromise, rejectPromise) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, headers: { Host: "127.0.0.1:4173", Accept: "text/event-stream" } });
    request.on("response", (response) => {
      response.on("data", () => {});
      resolvePromise({ request, response });
    });
    request.on("error", rejectPromise);
    request.end();
  });
}

async function waitFor(predicate, message, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
  }
  throw new Error(typeof message === "function" ? message() : message);
}

test("closing one SSE closes one remote log channel", { timeout: 10_000 }, async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  let remoteLogChannels = 0;
  const sshClients = new Set();
  const sshServer = new SshServer({ hostKeys: [privateKey] }, (client) => {
    sshClients.add(client);
    client.on("authentication", (context) => {
      if (context.method === "password" && context.password === "test-secret") context.accept();
      else context.reject();
    });
    client.on("ready", () => {
      client.on("session", (acceptSession) => {
        const session = acceptSession();
        let currentLogStream = null;
        let finishCurrentLog = null;
        session.on("signal", (acceptSignal, _rejectSignal) => {
          acceptSignal?.();
          finishCurrentLog?.();
          currentLogStream?.exit("TERM", false, "closed by viewer");
          currentLogStream?.end();
          currentLogStream?.close();
        });
        session.on("exec", (acceptExec, _rejectExec, info) => {
          const stream = acceptExec();
          if (info.command.startsWith("kubectl logs -f")) {
            currentLogStream = stream;
            remoteLogChannels += 1;
            let counted = true;
            const finish = () => {
              if (!counted) return;
              counted = false;
              remoteLogChannels -= 1;
            };
            finishCurrentLog = finish;
            stream.on("end", finish);
            stream.on("close", finish);
            stream.on("error", finish);
            stream.write("integration log line\n");
          } else if (info.command.startsWith("kubectl logs ")) {
            stream.write("history line one\nhistory line two\n");
            stream.exit(0);
            stream.end();
          } else if (info.command.startsWith("kubectl get namespace")) {
            stream.write("dt\nstaging\nkube-system\n");
            stream.exit(0);
            stream.end();
          } else if (info.command.startsWith("kubectl top pod")) {
            stream.write("admin-a 125m 512Mi\n");
            stream.exit(0);
            stream.end();
          } else if (info.command.includes("jstat -gcutil 1")) {
            stream.write("S0 S1 E O M CCS YGC YGCT FGC FGCT CGC CGCT GCT\n0.00 0.00 45.12 63.40 92.10 88.20 12 0.345 2 0.120 1 0.010 0.475\n");
            stream.exit(0);
            stream.end();
          } else {
            stream.exit(0);
            stream.end();
          }
        });
      });
    });
    client.on("close", () => sshClients.delete(client));
    client.on("error", () => {});
  });
  await new Promise((resolvePromise) => sshServer.listen(0, "127.0.0.1", resolvePromise));
  const sshPort = sshServer.address().port;
  const apiServer = createLogHarborServer();
  await new Promise((resolvePromise) => apiServer.listen(0, "127.0.0.1", resolvePromise));
  const apiPort = apiServer.address().port;
  const connectionId = "integration-server";
  let first;
  let second;

  try {
    await requestJson(apiPort, `/api/servers/${connectionId}`, "PUT", {
      directoryId: "production",
      name: "integration",
      host: "127.0.0.1",
      port: sshPort,
      username: "tester",
      authType: "password",
      runtime: "k8s",
      space: "dt",
    });
    const savedServers = await requestJson(apiPort, "/api/servers");
    assert.equal(savedServers.items[0].connected, false);
    assert.equal(savedServers.items[0].hasCredential, false);
    assert.equal("credential" in savedServers.items[0], false);
    await requestJson(apiPort, `/api/servers/${connectionId}/connect`, "POST", { credential: "test-secret" });

    const spaces = await requestJson(apiPort, `/api/servers/${connectionId}/spaces?runtime=k8s`);
    assert.deepEqual(spaces.items, ["dt", "staging", "kube-system"]);
    const history = await requestJson(apiPort, `/api/servers/${connectionId}/logs/history?runtime=k8s&space=dt&pod=admin-a&tail=750`);
    assert.equal(history.tail, 750);
    assert.equal(history.items.length, 2);
    assert.equal(history.items[0].line, "history line one");
    assert.equal(history.hasMore, false);
    assert.equal((await requestJson(apiPort, "/api/servers")).items[0].activeLogStreams, 0);
    const metrics = await requestJson(apiPort, `/api/servers/${connectionId}/metrics?runtime=k8s&space=dt&pod=admin-a`);
    assert.equal(metrics.pod, "admin-a");
    assert.equal(metrics.resource.available, true);
    assert.equal(metrics.resource.cpuMillicores, 125);
    assert.equal(metrics.resource.memoryBytes, 512 * 1024 * 1024);
    assert.equal(metrics.gc.available, true);
    assert.equal(metrics.gc.youngCollections, 12);
    assert.equal(metrics.gc.fullCollections, 2);
    assert.equal((await requestJson(apiPort, "/api/servers")).items[0].activeLogStreams, 0);

    first = await openSse(apiPort, `/api/servers/${connectionId}/logs/stream?runtime=k8s&space=dt&pod=admin-a&tail=500`);
    second = await openSse(apiPort, `/api/servers/${connectionId}/logs/stream?runtime=k8s&space=dt&pod=admin-b&tail=500`);

    const activeCount = async () => {
      const response = await requestJson(apiPort, "/api/servers");
      return response.items[0]?.activeLogStreams;
    };
    await waitFor(async () => (await activeCount()) === 2 && remoteLogChannels === 2, "两个日志 channel 未建立");

    first.response.socket.destroy();
    let observedActive = -1;
    await waitFor(async () => {
      observedActive = await activeCount();
      return observedActive === 1 && remoteLogChannels === 1;
    }, () => `关闭面板后没有只保留一个日志 channel（API=${observedActive}, SSH=${remoteLogChannels}）`);

    second.response.socket.destroy();
    await waitFor(async () => (await activeCount()) === 0 && remoteLogChannels === 0, "关闭页面后日志 channel 未全部结束");
  } finally {
    first?.response.destroy();
    second?.response.destroy();
    await requestJson(apiPort, `/api/servers/${connectionId}`, "DELETE").catch(() => {});
    await new Promise((resolvePromise) => apiServer.close(resolvePromise));
    for (const client of sshClients) client.end();
    await new Promise((resolvePromise) => sshServer.close(resolvePromise));
  }
});
