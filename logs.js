const MAX_CONTEXT_LINES = 50;
const INITIAL_LOG_LINES = 500;
const HISTORY_PAGE_LINES = 500;
const MAX_HISTORY_LINES = 5000;
const METRICS_POLL_MS = 5000;
const MAX_METRIC_SAMPLES = 60;

function clampContextLines(value, fallback = 2) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(0, Math.min(MAX_CONTEXT_LINES, parsed));
}

export function normalizeSearchConfig(input = {}) {
  return {
    keyword: String(input.keyword ?? "").trim(),
    before: clampContextLines(input.before),
    after: clampContextLines(input.after),
    caseSensitive: Boolean(input.caseSensitive),
  };
}

function includesKeyword(line, keyword, caseSensitive) {
  if (caseSensitive) return line.includes(keyword);
  return line.toLowerCase().includes(keyword.toLowerCase());
}

export function filterLogEntries(entries, inputConfig = {}) {
  const config = normalizeSearchConfig(inputConfig);
  if (!config.keyword) {
    return {
      filtered: false,
      matchCount: 0,
      visibleCount: entries.length,
      items: entries.map((entry) => ({ type: "line", entry, matched: false, context: false })),
    };
  }

  const matchingIndexes = [];
  entries.forEach((entry, index) => {
    if (includesKeyword(String(entry.line ?? ""), config.keyword, config.caseSensitive)) matchingIndexes.push(index);
  });
  if (!matchingIndexes.length) return { filtered: true, matchCount: 0, visibleCount: 0, items: [] };

  const matched = new Set(matchingIndexes);
  const visible = new Set();
  for (const index of matchingIndexes) {
    const start = Math.max(0, index - config.before);
    const end = Math.min(entries.length - 1, index + config.after);
    for (let current = start; current <= end; current += 1) visible.add(current);
  }

  const items = [];
  let previous = -1;
  for (const index of [...visible].sort((a, b) => a - b)) {
    const omitted = index - previous - 1;
    if (omitted > 0) items.push({ type: "gap", count: omitted });
    items.push({ type: "line", entry: entries[index], matched: matched.has(index), context: !matched.has(index) });
    previous = index;
  }
  const trailing = entries.length - previous - 1;
  if (trailing > 0) items.push({ type: "gap", count: trailing });

  return { filtered: true, matchCount: matchingIndexes.length, visibleCount: visible.size, items };
}

function sameLogEntry(left, right) {
  return left?.kind === right?.kind && String(left?.line ?? "") === String(right?.line ?? "");
}

export function mergeHistoryEntries(historyItems, currentEntries, maxLines = 5000) {
  const history = historyItems.map((entry) => ({ kind: entry.kind || "stdout", line: String(entry.line ?? "") }));
  const current = currentEntries.map((entry) => ({ kind: entry.kind || "stdout", line: String(entry.line ?? "") }));
  if (!history.length) return current.slice(-maxLines).map((entry, index) => ({ ...entry, number: index + 1 }));

  let bestEnd = -1;
  let bestLength = 0;
  const historyLast = history.at(-1);
  for (let end = current.length - 1; end >= 0; end -= 1) {
    if (!sameLogEntry(current[end], historyLast)) continue;
    let length = 0;
    while (
      length < history.length
      && end - length >= 0
      && sameLogEntry(history[history.length - 1 - length], current[end - length])
    ) length += 1;
    if (length > bestLength) {
      bestLength = length;
      bestEnd = end;
    }
  }

  let merged;
  if (bestEnd >= 0) {
    merged = [...history, ...current.slice(bestEnd + 1)];
  } else {
    merged = [...history, ...current];
  }

  return merged.slice(-maxLines).map((entry, index) => ({ ...entry, number: index + 1 }));
}

function startLogViewer() {

const params = new URLSearchParams(window.location.search);
let serverId = params.get("server") || "";
const initialServerId = serverId;
let runtime = params.get("runtime") === "docker" ? "docker" : "k8s";
let space = params.get("space") || "dt";
const query = params.get("q") || "";
const status = new Set(["all", "Running", "Pending", "Failed", "Succeeded"]).has(params.get("status"))
  ? params.get("status")
  : "all";
const pods = [...new Set(params.getAll("pod"))].filter(Boolean).slice(0, 2);
const initialSearch = normalizeSearchConfig({
  keyword: params.get("find") || "",
  before: params.get("before") ?? 2,
  after: params.get("after") ?? 2,
  caseSensitive: params.get("case") === "1",
});

const state = {
  layout: "horizontal",
  fontSize: 16,
  streams: new Map(),
  availablePods: pods.map((name) => ({ name, status: "已打开", ready: "—" })),
  podListLoading: true,
  podListError: null,
  servers: [],
  spaces: [space],
  contextVersion: 0,
  splitRatios: { horizontal: 50, vertical: 50 },
  splitDrag: null,
  search: initialSearch,
  metricsOpen: false,
  metricsRefreshing: false,
  metricsTimer: null,
  metricsData: new Map(),
  metricsSamples: new Map(),
  toastTimer: null,
};

const elements = {
  viewerMain: document.querySelector("#viewerMain"),
  template: document.querySelector("#logPaneTemplate"),
  serverSelect: document.querySelector("#serverSelect"),
  runtimeLabel: document.querySelector("#runtimeLabel"),
  spaceSelect: document.querySelector("#spaceSelect"),
  globalState: document.querySelector("#globalStreamState"),
  fontSizeLabel: document.querySelector("#fontSizeLabel"),
  fontDecrease: document.querySelector("#fontDecrease"),
  fontIncrease: document.querySelector("#fontIncrease"),
  closeViewer: document.querySelector("#closeViewerButton"),
  podPicker: document.querySelector("#podPicker"),
  podPickerButton: document.querySelector("#podPickerButton"),
  podPickerMenu: document.querySelector("#podPickerMenu"),
  podPickerSummary: document.querySelector("#podPickerSummary"),
  podPickerFilterLabel: document.querySelector("#podPickerFilterLabel"),
  podPickerOptions: document.querySelector("#podPickerOptions"),
  metricsButton: document.querySelector("#metricsButton"),
  metricsButtonSummary: document.querySelector("#metricsButtonSummary"),
  metricsDrawer: document.querySelector("#metricsDrawer"),
  metricsContext: document.querySelector("#metricsContext"),
  metricsGrid: document.querySelector("#metricsGrid"),
  metricsRefreshState: document.querySelector("#metricsRefreshState"),
  metricsRefreshButton: document.querySelector("#metricsRefreshButton"),
  metricsCloseButton: document.querySelector("#metricsCloseButton"),
  searchControl: document.querySelector("#logSearchControl"),
  searchButton: document.querySelector("#searchConfigButton"),
  searchMenu: document.querySelector("#searchConfigMenu"),
  searchSummary: document.querySelector("#searchConfigSummary"),
  searchKeyword: document.querySelector("#logSearchKeyword"),
  searchBefore: document.querySelector("#logSearchBefore"),
  searchAfter: document.querySelector("#logSearchAfter"),
  searchCaseSensitive: document.querySelector("#logSearchCaseSensitive"),
  searchClear: document.querySelector("#searchClearButton"),
  toast: document.querySelector("#viewerToast"),
};

function showToast(message) {
  window.clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add("is-visible");
  state.toastTimer = window.setTimeout(() => elements.toast.classList.remove("is-visible"), 2200);
}

function setStreamState(target, mode, label) {
  target.classList.remove("is-live", "is-error", "is-ended");
  if (mode) target.classList.add(`is-${mode}`);
  target.querySelector("b").textContent = label;
}

function updateGlobalState() {
  const records = [...state.streams.values()];
  if (!records.length) {
    setStreamState(elements.globalState, "ended", "NO STREAM");
    return;
  }
  const liveCount = records.filter((record) => record.status === "live").length;
  const errorCount = records.filter((record) => record.status === "error").length;
  if (liveCount) {
    setStreamState(elements.globalState, "live", `${liveCount} STREAMING`);
  } else if (errorCount === records.length) {
    setStreamState(elements.globalState, "error", "STREAM ERROR");
  } else {
    setStreamState(elements.globalState, "", "CONNECTING");
  }
}

function setMetricsRefreshState(mode, label) {
  elements.metricsRefreshState.classList.remove("is-live", "is-loading", "is-error");
  if (mode) elements.metricsRefreshState.classList.add(`is-${mode}`);
  elements.metricsRefreshState.querySelector("b").textContent = label;
}

function formatMetricNumber(value, digits = 1) {
  if (value === null || value === undefined || value === "") return "—";
  if (!Number.isFinite(Number(value))) return "—";
  const number = Number(value);
  if (Number.isInteger(number)) return String(number);
  return number.toFixed(digits).replace(/\.0+$/, "");
}

function formatMemoryMetric(bytes) {
  const number = Number(bytes);
  if (!Number.isFinite(number)) return { value: "—", unit: "", detail: "未采样" };
  const mebibytes = number / (1024 ** 2);
  if (mebibytes >= 1024) {
    return { value: formatMetricNumber(mebibytes / 1024, 2), unit: "GiB", detail: `${formatMetricNumber(mebibytes, 0)} MiB` };
  }
  return { value: formatMetricNumber(mebibytes, mebibytes < 10 ? 2 : 1), unit: "MiB", detail: `${Math.round(number).toLocaleString("zh-CN")} bytes` };
}

function createMetricStat(label, value, unit, detail, kind) {
  const stat = document.createElement("section");
  stat.className = `metric-stat is-${kind}`;
  const heading = document.createElement("span");
  heading.textContent = label;
  const output = document.createElement("output");
  output.append(document.createTextNode(value));
  if (unit) {
    const suffix = document.createElement("small");
    suffix.textContent = unit;
    output.append(suffix);
  }
  const description = document.createElement("small");
  description.textContent = detail;
  description.title = detail;
  stat.append(heading, output, description);
  return stat;
}

function createSparkline(samples, key) {
  const namespace = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(namespace, "svg");
  svg.classList.add("metric-sparkline");
  svg.setAttribute("viewBox", "0 0 300 80");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const y of [18, 44, 70]) {
    const grid = document.createElementNS(namespace, "line");
    grid.classList.add("grid");
    grid.setAttribute("x1", "0");
    grid.setAttribute("x2", "300");
    grid.setAttribute("y1", String(y));
    grid.setAttribute("y2", String(y));
    svg.append(grid);
  }
  const points = samples
    .map((sample, index) => ({ index, value: Number(sample[key]) }))
    .filter((point) => Number.isFinite(point.value));
  if (!points.length) return svg;
  const peak = Math.max(1, ...points.map((point) => point.value)) * 1.12;
  const denominator = Math.max(1, samples.length - 1);
  const coordinates = points.map((point) => ({
    x: samples.length === 1 ? 300 : (point.index / denominator) * 300,
    y: 70 - (point.value / peak) * 56,
  }));
  const lineData = coordinates.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
  const area = document.createElementNS(namespace, "path");
  area.classList.add("area");
  area.setAttribute("d", `M${coordinates[0].x.toFixed(1)},70 ${lineData.replace(/^M/, "L")} L${coordinates.at(-1).x.toFixed(1)},70 Z`);
  const line = document.createElementNS(namespace, "path");
  line.classList.add("line");
  line.setAttribute("d", lineData);
  const dot = document.createElementNS(namespace, "circle");
  dot.classList.add("dot");
  dot.setAttribute("cx", coordinates.at(-1).x.toFixed(1));
  dot.setAttribute("cy", coordinates.at(-1).y.toFixed(1));
  dot.setAttribute("r", "3.4");
  svg.append(area, line, dot);
  return svg;
}

function createMetricTrend(label, current, samples, key, kind) {
  const trend = document.createElement("section");
  trend.className = `metric-trend is-${kind}`;
  const header = document.createElement("div");
  header.className = "metric-trend-header";
  const title = document.createElement("span");
  title.textContent = label;
  const value = document.createElement("b");
  value.textContent = current;
  header.append(title, value);
  trend.append(header, createSparkline(samples, key));
  return trend;
}

function createUnavailable(message) {
  const unavailable = document.createElement("div");
  unavailable.className = "metrics-unavailable";
  unavailable.textContent = message;
  return unavailable;
}

function createGcDetails(gc) {
  if (!gc?.available) return createUnavailable(gc?.message || "正在等待 JVM GC 指标");
  const details = document.createElement("div");
  details.className = "metrics-gc-details";
  const values = [
    ["YOUNG GC", `${formatMetricNumber(gc.youngCollections, 0)} / ${formatMetricNumber(gc.youngSeconds, 3)}s`],
    ["FULL GC", `${formatMetricNumber(gc.fullCollections, 0)} / ${formatMetricNumber(gc.fullSeconds, 3)}s`],
    ["EDEN", `${formatMetricNumber(gc.edenPercent, 1)}%`],
    ["OLD", `${formatMetricNumber(gc.oldPercent, 1)}%`],
    ["META", `${formatMetricNumber(gc.metaspacePercent, 1)}%`],
    ["CCS", `${formatMetricNumber(gc.compressedClassPercent, 1)}%`],
  ];
  for (const [label, value] of values) {
    const item = document.createElement("div");
    item.className = "gc-detail";
    const heading = document.createElement("span");
    heading.textContent = label;
    const output = document.createElement("b");
    output.textContent = value;
    item.append(heading, output);
    details.append(item);
  }
  return details;
}

function createMetricsCard(pod) {
  const entry = state.metricsData.get(pod);
  const payload = entry?.payload;
  const resource = payload?.resource;
  const gc = payload?.gc;
  const samples = state.metricsSamples.get(pod) || [];
  const isLoading = !entry;
  const isFailed = Boolean(entry?.error) || Boolean(payload && !resource?.available && !gc?.available);
  const isDegraded = Boolean(payload && resource?.available !== gc?.available);
  const card = document.createElement("article");
  card.className = `metrics-card${isLoading ? " is-loading" : ""}${isFailed ? " is-error" : ""}${isDegraded ? " is-degraded" : ""}`;

  const header = document.createElement("header");
  header.className = "metrics-card-header";
  const identity = document.createElement("div");
  identity.className = "metrics-card-identity";
  const name = document.createElement("strong");
  name.textContent = pod;
  name.title = pod;
  const metadata = document.createElement("span");
  const workload = state.availablePods.find((item) => item.name === pod);
  metadata.textContent = `${runtime.toUpperCase()} · ${space} · ${workload?.status || "已选择"}`;
  identity.append(name, metadata);
  const badge = document.createElement("span");
  badge.className = "metrics-card-badge";
  badge.textContent = isLoading
    ? (state.metricsRefreshing ? "SAMPLING" : "WAITING")
    : (entry?.error ? "API ERROR" : (isFailed ? "UNAVAILABLE" : (isDegraded ? "DEGRADED" : "LIVE")));
  header.append(identity, badge);

  const memory = formatMemoryMetric(resource?.memoryBytes);
  const cpuUsesPercent = Number.isFinite(Number(resource?.cpuPercent));
  const cpuValue = cpuUsesPercent ? resource.cpuPercent : resource?.cpuMillicores;
  const cpuUnit = cpuUsesPercent ? "%" : "m";
  const cpuDetail = resource?.available
    ? (cpuUsesPercent ? `${formatMetricNumber(resource.cpuMillicores, 1)} millicores` : "当前 CPU 使用量")
    : "未采样";
  const primary = document.createElement("div");
  primary.className = "metrics-primary-grid";
  primary.append(
    createMetricStat("CPU", formatMetricNumber(resource?.available ? cpuValue : null, 1), resource?.available ? cpuUnit : "", cpuDetail, "cpu"),
    createMetricStat("MEMORY", resource?.available ? memory.value : "—", resource?.available ? memory.unit : "", resource?.available ? memory.detail : "未采样", "memory"),
    createMetricStat("GC TOTAL", formatMetricNumber(gc?.available ? gc.totalSeconds : null, 3), gc?.available ? "s" : "", gc?.available ? `Young ${formatMetricNumber(gc.youngCollections, 0)} · Full ${formatMetricNumber(gc.fullCollections, 0)}` : "未采样", "gc"),
  );

  const trends = document.createElement("div");
  trends.className = "metrics-trends";
  const memoryMiB = resource?.available && Number.isFinite(Number(resource.memoryBytes)) ? resource.memoryBytes / (1024 ** 2) : null;
  trends.append(
    createMetricTrend(`CPU · 最近 ${samples.length || 0} 次`, resource?.available ? `${formatMetricNumber(cpuValue, 1)}${cpuUnit}` : "等待样本", samples, "cpu", "cpu"),
    createMetricTrend("MEMORY · MiB", Number.isFinite(memoryMiB) ? `${formatMetricNumber(memoryMiB, 1)} MiB` : "等待样本", samples, "memory", "memory"),
  );

  const footer = document.createElement("footer");
  footer.className = "metrics-card-footer";
  const source = document.createElement("span");
  source.textContent = runtime === "docker" ? "docker stats + jstat" : "kubectl top + jstat";
  const sampledAt = document.createElement("b");
  sampledAt.textContent = payload?.sampledAt
    ? `采样 ${new Date(payload.sampledAt).toLocaleTimeString("zh-CN", { hour12: false })}`
    : "等待首次采样";
  footer.append(source, sampledAt);

  card.append(header, primary, trends);
  if (entry?.error) {
    card.append(createUnavailable(`监控请求失败：${entry.error}`));
  } else if (!resource?.available) {
    card.append(createUnavailable(resource?.message || "正在等待 CPU / 内存指标"));
  }
  card.append(createGcDetails(gc), footer);
  return card;
}

function renderMetrics() {
  const selectedPods = [...state.streams.keys()];
  const selectedMetricEntries = selectedPods.map((pod) => state.metricsData.get(pod)).filter(Boolean);
  const unavailableCount = selectedMetricEntries.filter((entry) => (
    entry.error || (!entry.payload?.resource?.available && !entry.payload?.gc?.available)
  )).length;
  const degradedCount = selectedMetricEntries.filter((entry) => (
    !entry.error && entry.payload?.resource?.available !== entry.payload?.gc?.available
  )).length;
  const metricStatus = state.metricsRefreshing
    ? "采样中"
    : (selectedMetricEntries.length === selectedPods.length && unavailableCount === selectedPods.length
      ? "ERROR"
      : (unavailableCount || degradedCount ? "降级" : (selectedMetricEntries.length ? "LIVE" : "等待")));
  elements.metricsButton.classList.toggle("is-active", state.metricsOpen);
  elements.metricsButton.setAttribute("aria-expanded", String(state.metricsOpen));
  elements.metricsButtonSummary.textContent = state.metricsOpen
    ? (selectedPods.length ? `${selectedPods.length} POD · ${metricStatus}` : "等待 Pod")
    : "未打开";
  const server = state.servers.find((item) => item.id === serverId);
  elements.metricsContext.textContent = `${server?.name || "当前服务"} · ${space} · 每 5 秒采样 · 保留最近 ${MAX_METRIC_SAMPLES} 次`;
  elements.metricsRefreshButton.disabled = state.metricsRefreshing || !selectedPods.length;
  elements.metricsGrid.replaceChildren();
  if (!selectedPods.length) {
    const empty = document.createElement("div");
    empty.className = "metrics-empty";
    const title = document.createElement("strong");
    title.textContent = "先选择需要观察的 Pod";
    const hint = document.createElement("span");
    hint.textContent = "监控只会采样当前正在查看日志的 1–2 个 Pod";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "选择 Pod";
    button.addEventListener("click", () => setPodPickerOpen(true));
    empty.append(title, hint, button);
    elements.metricsGrid.append(empty);
    if (state.metricsOpen) setMetricsRefreshState("", "WAITING");
    return;
  }
  for (const pod of selectedPods) elements.metricsGrid.append(createMetricsCard(pod));
}

function syncMetricsPolling() {
  window.clearInterval(state.metricsTimer);
  state.metricsTimer = null;
  if (!state.metricsOpen || !state.streams.size) return;
  state.metricsTimer = window.setInterval(() => refreshMetrics(), METRICS_POLL_MS);
}

async function refreshMetrics() {
  if (!state.metricsOpen || state.metricsRefreshing) return;
  const selectedPods = [...state.streams.keys()];
  if (!selectedPods.length) {
    renderMetrics();
    return;
  }
  const version = state.contextVersion;
  state.metricsRefreshing = true;
  setMetricsRefreshState("loading", "SAMPLING");
  renderMetrics();
  const results = await Promise.all(selectedPods.map(async (pod) => {
    try {
      const metricParams = new URLSearchParams({ runtime, space, pod });
      const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/metrics?${metricParams}`, {
        headers: { Accept: "application/json" },
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error?.message || `监控请求失败（HTTP ${response.status}）`);
      return { pod, payload, error: null };
    } catch (error) {
      return { pod, payload: null, error: error.message || "监控请求失败" };
    }
  }));
  if (version === state.contextVersion) {
    for (const result of results) {
      if (!state.streams.has(result.pod)) continue;
      state.metricsData.set(result.pod, { payload: result.payload, error: result.error });
      const resource = result.payload?.resource;
      if (!resource?.available) continue;
      const cpu = Number.isFinite(Number(resource.cpuPercent)) ? Number(resource.cpuPercent) : Number(resource.cpuMillicores);
      const memory = Number(resource.memoryBytes) / (1024 ** 2);
      if (!Number.isFinite(cpu) && !Number.isFinite(memory)) continue;
      const samples = state.metricsSamples.get(result.pod) || [];
      samples.push({ at: result.payload.sampledAt, cpu, memory });
      if (samples.length > MAX_METRIC_SAMPLES) samples.splice(0, samples.length - MAX_METRIC_SAMPLES);
      state.metricsSamples.set(result.pod, samples);
    }
  }
  state.metricsRefreshing = false;
  if (!state.metricsOpen) return;
  const successCount = results.filter((result) => result.payload?.resource?.available || result.payload?.gc?.available).length;
  if (successCount) setMetricsRefreshState("live", `${successCount} POD LIVE`);
  else setMetricsRefreshState("error", "UNAVAILABLE");
  renderMetrics();
}

function setMetricsOpen(open) {
  state.metricsOpen = open;
  elements.metricsDrawer.hidden = !open;
  if (open) {
    setPodPickerOpen(false);
    setSearchMenuOpen(false);
  } else {
    setMetricsRefreshState("", "PAUSED");
  }
  renderMetrics();
  syncMetricsPolling();
  if (open) refreshMetrics();
}

function syncMetricsWithStreams() {
  const selected = new Set(state.streams.keys());
  for (const pod of state.metricsData.keys()) if (!selected.has(pod)) state.metricsData.delete(pod);
  for (const pod of state.metricsSamples.keys()) if (!selected.has(pod)) state.metricsSamples.delete(pod);
  renderMetrics();
  syncMetricsPolling();
  if (state.metricsOpen && selected.size) refreshMetrics();
}

function setSplitRatio(nextRatio) {
  const ratio = Math.max(20, Math.min(80, Math.round(nextRatio * 10) / 10));
  state.splitRatios[state.layout] = ratio;
  elements.viewerMain.style.setProperty("--split-ratio", `${ratio}%`);
  const splitter = elements.viewerMain.querySelector(".log-splitter");
  splitter?.setAttribute("aria-valuenow", String(Math.round(ratio)));
}

function endSplitDrag() {
  if (!state.splitDrag) return;
  state.splitDrag.splitter.classList.remove("is-dragging");
  document.body.classList.remove("is-resizing", "is-resizing-horizontal", "is-resizing-vertical");
  document.removeEventListener("pointermove", moveSplitDrag);
  document.removeEventListener("pointerup", endSplitDrag);
  document.removeEventListener("pointercancel", endSplitDrag);
  state.splitDrag = null;
}

function moveSplitDrag(event) {
  if (!state.splitDrag) return;
  const rect = elements.viewerMain.getBoundingClientRect();
  const ratio = state.layout === "horizontal"
    ? ((event.clientX - rect.left) / rect.width) * 100
    : ((event.clientY - rect.top) / rect.height) * 100;
  setSplitRatio(ratio);
}

function beginSplitDrag(event) {
  event.preventDefault();
  const splitter = event.currentTarget;
  state.splitDrag = { splitter };
  splitter.classList.add("is-dragging");
  document.body.classList.add("is-resizing", `is-resizing-${state.layout}`);
  document.addEventListener("pointermove", moveSplitDrag);
  document.addEventListener("pointerup", endSplitDrag);
  document.addEventListener("pointercancel", endSplitDrag);
}

function syncSplitter() {
  const panes = [...elements.viewerMain.querySelectorAll(".log-pane")];
  let splitter = elements.viewerMain.querySelector(".log-splitter");
  const hasSplit = panes.length === 2;
  elements.viewerMain.classList.toggle("has-split", hasSplit);
  if (!hasSplit) {
    endSplitDrag();
    splitter?.remove();
    return;
  }
  if (!splitter) {
    splitter = document.createElement("div");
    splitter.className = "log-splitter";
    splitter.tabIndex = 0;
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-label", "调整两个日志窗口大小");
    splitter.setAttribute("aria-valuemin", "20");
    splitter.setAttribute("aria-valuemax", "80");
    splitter.title = "拖动调整大小，双击恢复均分";
    splitter.addEventListener("pointerdown", beginSplitDrag);
    splitter.addEventListener("dblclick", () => setSplitRatio(50));
    splitter.addEventListener("keydown", (event) => {
      const keys = state.layout === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      if (!keys.includes(event.key)) return;
      event.preventDefault();
      const direction = new Set(["ArrowLeft", "ArrowUp"]).has(event.key) ? -1 : 1;
      setSplitRatio(state.splitRatios[state.layout] + direction * 2);
    });
  }
  splitter.setAttribute("aria-orientation", state.layout === "horizontal" ? "vertical" : "horizontal");
  panes[1].before(splitter);
  setSplitRatio(state.splitRatios[state.layout]);
}

function updateLayout() {
  elements.viewerMain.classList.toggle("layout-horizontal", state.layout === "horizontal");
  elements.viewerMain.classList.toggle("layout-vertical", state.layout === "vertical");
  elements.viewerMain.classList.toggle("is-single", state.streams.size <= 1);
  document.querySelectorAll("[data-layout]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.layout === state.layout);
    button.disabled = state.streams.size <= 1;
  });
  syncSplitter();
}

function updateUrl() {
  const next = new URLSearchParams({ server: serverId, runtime, space, q: query, status });
  state.streams.forEach((_record, pod) => next.append("pod", pod));
  if (state.search.keyword) {
    next.set("find", state.search.keyword);
    next.set("before", String(state.search.before));
    next.set("after", String(state.search.after));
    if (state.search.caseSensitive) next.set("case", "1");
  }
  window.history.replaceState(null, "", `/logs.html?${next}`);
}

function appendSystemLine(record, message, kind = "stderr") {
  record.pendingLines.push({ kind, line: message });
  scheduleFlush(record);
}

function scheduleFlush(record) {
  if (record.flushScheduled || record.closed) return;
  record.flushScheduled = true;
  window.requestAnimationFrame(() => flushLines(record));
}

function appendHighlightedText(target, line, keyword, caseSensitive) {
  const source = String(line ?? "");
  if (!keyword) {
    target.textContent = source;
    return;
  }
  const haystack = caseSensitive ? source : source.toLowerCase();
  const needle = caseSensitive ? keyword : keyword.toLowerCase();
  let cursor = 0;
  while (cursor < source.length) {
    const index = haystack.indexOf(needle, cursor);
    if (index < 0) break;
    if (index > cursor) target.append(document.createTextNode(source.slice(cursor, index)));
    const mark = document.createElement("mark");
    mark.textContent = source.slice(index, index + keyword.length);
    target.append(mark);
    cursor = index + keyword.length;
  }
  if (cursor < source.length) target.append(document.createTextNode(source.slice(cursor)));
}

function createLogRow(entry, { matched = false, context = false } = {}) {
  const row = document.createElement("div");
  row.className = `log-row${entry.kind === "stderr" ? " is-stderr" : ""}${matched ? " is-match" : ""}${context ? " is-context" : ""}`;
  const number = document.createElement("span");
  number.className = "log-number";
  number.textContent = String(entry.number);
  const text = document.createElement("span");
  text.className = "log-text";
  if (matched) appendHighlightedText(text, entry.line, state.search.keyword, state.search.caseSensitive);
  else text.textContent = entry.line;
  row.append(number, text);
  return row;
}

function updateRecordCounter(record, result = null) {
  record.pane.querySelector(".history-summary b").textContent = String(record.buffer.length);
  const counter = record.pane.querySelector(".line-counter");
  if (!result?.filtered) {
    counter.textContent = `${record.buffer.length} 行`;
    return;
  }
  counter.textContent = `${result.visibleCount} / ${record.buffer.length} 行 · ${result.matchCount} 条命中`;
}

function isNearLatest(record) {
  return record.output.scrollHeight - record.output.scrollTop - record.output.clientHeight < 90;
}

function setOutputScroll(record, top) {
  record.suppressScroll = true;
  record.output.scrollTop = Math.max(0, top);
  window.cancelAnimationFrame(record.scrollReleaseFrame);
  record.scrollReleaseFrame = window.requestAnimationFrame(() => { record.suppressScroll = false; });
}

function updateNewLinesButton(record) {
  record.latestButton.hidden = record.followOutput || record.unseenLines <= 0;
  record.latestButton.textContent = record.unseenLines > 0 ? `↓ ${record.unseenLines} 条新日志` : "↓ 回到最新";
}

function scrollToLatest(record) {
  record.followOutput = true;
  record.unseenLines = 0;
  setOutputScroll(record, record.output.scrollHeight);
  updateNewLinesButton(record);
}

function updateHistoryControl(record) {
  record.historyButton.classList.toggle("is-loading", record.historyLoading);
  record.historyButton.classList.toggle("is-end", !record.hasMoreHistory);
  record.historyButton.classList.toggle("is-error", Boolean(record.historyError));
  record.historyButton.disabled = record.historyLoading || !record.hasMoreHistory;
  if (record.historyLoading) record.historyButton.textContent = "正在读取更早日志…";
  else if (record.historyError) record.historyButton.textContent = `加载失败：${record.historyError}（点击重试）`;
  else if (!record.hasMoreHistory) record.historyButton.textContent = "已到达当前可读取的最早日志";
  else record.historyButton.textContent = "↑ 向上滚动加载更早日志";
}

function handleLogScroll(record) {
  if (record.suppressScroll || record.closed) return;
  record.followOutput = isNearLatest(record);
  if (record.followOutput) record.unseenLines = 0;
  updateNewLinesButton(record);
  if (record.output.scrollTop <= 64 && record.buffer.length) loadEarlierLogs(record);
}

function renderBufferedRecord(record, options = {}) {
  const previousTop = options.anchor?.top ?? record.output.scrollTop;
  const previousHeight = options.anchor?.height ?? record.output.scrollHeight;
  const shouldFollow = options.follow ?? record.followOutput;
  const result = filterLogEntries(record.buffer, state.search);
  record.output.replaceChildren(record.historyButton);
  updateHistoryControl(record);
  record.pane.classList.toggle("is-filtered", result.filtered);
  if (result.filtered && !result.matchCount) {
    const empty = document.createElement("div");
    empty.className = "log-filter-empty";
    const title = document.createElement("strong");
    title.textContent = `未找到“${state.search.keyword}”`;
    const hint = document.createElement("span");
    hint.textContent = `持续检索最近 ${record.buffer.length} 行，新日志到达后会自动更新`;
    empty.append(title, hint);
    record.output.append(empty);
  } else {
    const fragment = document.createDocumentFragment();
    for (const item of result.items) {
      if (item.type === "gap") {
        const gap = document.createElement("div");
        gap.className = "log-gap";
        gap.textContent = `… 已省略 ${item.count} 行 …`;
        fragment.append(gap);
      } else {
        fragment.append(createLogRow(item.entry, item));
      }
    }
    record.output.append(fragment);
  }
  updateRecordCounter(record, result);
  if (options.anchor) {
    setOutputScroll(record, previousTop + record.output.scrollHeight - previousHeight);
  } else if (shouldFollow) {
    scrollToLatest(record);
  } else {
    setOutputScroll(record, previousTop);
  }
  updateNewLinesButton(record);
}

function flushLines(record) {
  record.flushScheduled = false;
  if (record.closed || !record.pendingLines.length) return;
  const shouldFollow = record.followOutput || isNearLatest(record);
  record.output.querySelector(".log-waiting")?.remove();
  const entries = [];
  for (const entry of record.pendingLines.splice(0)) {
    record.totalLines += 1;
    const buffered = { ...entry, number: record.totalLines };
    entries.push(buffered);
    record.buffer.push(buffered);
  }
  if (record.buffer.length > MAX_HISTORY_LINES) record.buffer.splice(0, record.buffer.length - MAX_HISTORY_LINES);

  if (state.search.keyword) {
    if (!shouldFollow) record.unseenLines += entries.length;
    renderBufferedRecord(record, { follow: shouldFollow });
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of entries) fragment.append(createLogRow(entry));
  record.output.append(fragment);
  while (record.output.querySelectorAll(".log-row").length > MAX_HISTORY_LINES) record.output.querySelector(".log-row")?.remove();
  updateRecordCounter(record);
  if (shouldFollow) scrollToLatest(record);
  else {
    record.unseenLines += entries.length;
    updateNewLinesButton(record);
  }
}

function stopStream(pod) {
  const record = state.streams.get(pod);
  if (!record) return;
  record.closed = true;
  window.cancelAnimationFrame(record.scrollReleaseFrame);
  record.source?.close();
  state.streams.delete(pod);
}

function renderEmptyState() {
  if (state.streams.size || elements.viewerMain.querySelector(".viewer-empty")) return;
  const empty = document.createElement("div");
  empty.className = "viewer-empty";
  const title = document.createElement("strong");
  title.textContent = "暂未选择日志 Pod";
  const text = document.createElement("p");
  text.textContent = "使用页面顶部的 Pod 选择器打开一个或两个日志流。";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "选择 Pod";
  button.addEventListener("click", () => setPodPickerOpen(true));
  empty.append(title, text, button);
  elements.viewerMain.append(empty);
}

function closePane(pod) {
  const record = state.streams.get(pod);
  if (!record) return;
  stopStream(pod);
  record.pane.remove();
  updateLayout();
  updateUrl();
  updateGlobalState();
  renderPodPicker();
  renderEmptyState();
  syncMetricsWithStreams();
  showToast(`已关闭 ${pod}，远端日志进程同步停止`);
}

async function copyPane(record) {
  const text = [...record.output.querySelectorAll(".log-text")].map((item) => item.textContent).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制 ${record.pod} 的 ${text ? text.split("\n").length : 0} 行日志`);
  } catch {
    showToast("浏览器不允许复制，请在日志区中手动选择");
  }
}

function clearPane(record) {
  record.output.replaceChildren(record.historyButton);
  record.buffer.length = 0;
  record.pendingLines.length = 0;
  record.totalLines = 0;
  record.unseenLines = 0;
  record.followOutput = true;
  record.historyTail = INITIAL_LOG_LINES;
  record.hasMoreHistory = true;
  record.historyError = null;
  record.pane.querySelector(".line-counter").textContent = "0 行";
  record.pane.querySelector(".history-summary b").textContent = "0";
  updateNewLinesButton(record);
  updateHistoryControl(record);
  appendSystemLine(record, "当前显示已清空，日志流仍在继续…", "stdout");
}

async function loadEarlierLogs(record) {
  if (record.closed || record.historyLoading || !record.hasMoreHistory || !record.buffer.length) return;
  record.historyLoading = true;
  record.historyError = null;
  updateHistoryControl(record);
  const anchor = { top: record.output.scrollTop, height: record.output.scrollHeight };
  const nextTail = Math.min(
    MAX_HISTORY_LINES,
    Math.max(record.historyTail, record.buffer.length, INITIAL_LOG_LINES) + HISTORY_PAGE_LINES,
  );
  try {
    const historyParams = new URLSearchParams({ runtime, space, pod: record.pod, tail: String(nextTail) });
    const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/logs/history?${historyParams}`, {
      headers: { Accept: "application/json" },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || `历史日志读取失败（HTTP ${response.status}）`);
    if (record.closed) return;
    const historyItems = Array.isArray(payload.items) ? payload.items : [];
    record.buffer = mergeHistoryEntries(historyItems, record.buffer, MAX_HISTORY_LINES);
    record.totalLines = record.buffer.length;
    record.historyTail = nextTail;
    record.hasMoreHistory = Boolean(payload.hasMore) && nextTail < MAX_HISTORY_LINES;
    record.historyError = null;
    renderBufferedRecord(record, { follow: false, anchor });
  } catch (error) {
    if (record.closed) return;
    record.historyError = error.message || "历史日志读取失败";
  } finally {
    record.historyLoading = false;
    if (!record.closed) updateHistoryControl(record);
  }
}

function createPane(pod) {
  elements.viewerMain.querySelector(".viewer-empty")?.remove();
  const pane = elements.template.content.firstElementChild.cloneNode(true);
  pane.dataset.pod = pod;
  pane.querySelector(".pane-pod-name").textContent = pod;
  const command = runtime === "docker"
    ? `docker logs -f --tail 500 ${pod}`
    : `kubectl logs -f -n ${space} ${pod} --tail 500`;
  pane.querySelector(".pane-command").textContent = command;
  const record = {
    pod,
    pane,
    output: pane.querySelector(".log-output"),
    statusElement: pane.querySelector(".pane-stream-state"),
    source: null,
    status: "connecting",
    totalLines: 0,
    buffer: [],
    historyButton: pane.querySelector('[data-action="history"]'),
    latestButton: pane.querySelector('[data-action="latest"]'),
    historyTail: INITIAL_LOG_LINES,
    historyLoading: false,
    historyError: null,
    hasMoreHistory: true,
    followOutput: true,
    unseenLines: 0,
    suppressScroll: false,
    scrollReleaseFrame: 0,
    pendingLines: [],
    flushScheduled: false,
    closed: false,
  };
  pane.querySelector('[data-action="copy"]').addEventListener("click", () => copyPane(record));
  pane.querySelector('[data-action="clear"]').addEventListener("click", () => clearPane(record));
  pane.querySelector('[data-action="close"]').addEventListener("click", () => closePane(pod));
  record.historyButton.addEventListener("click", () => loadEarlierLogs(record));
  record.latestButton.addEventListener("click", () => scrollToLatest(record));
  record.output.addEventListener("scroll", () => handleLogScroll(record), { passive: true });
  elements.viewerMain.append(pane);
  state.streams.set(pod, record);
  return record;
}

function connectStream(record) {
  const streamParams = new URLSearchParams({ runtime, space, pod: record.pod, tail: "500" });
  const source = new EventSource(`/api/servers/${encodeURIComponent(serverId)}/logs/stream?${streamParams}`);
  record.source = source;
  source.onopen = () => {
    if (record.closed) return;
    record.status = "live";
    setStreamState(record.statusElement, "live", "STREAMING");
    updateGlobalState();
  };
  source.addEventListener("meta", (event) => {
    if (record.closed) return;
    try {
      const payload = JSON.parse(event.data);
      if (payload.command) record.pane.querySelector(".pane-command").textContent = payload.command;
    } catch { /* ignore malformed metadata */ }
  });
  source.addEventListener("line", (event) => {
    if (record.closed) return;
    try {
      const payload = JSON.parse(event.data);
      record.pendingLines.push({ kind: payload.kind, line: String(payload.line ?? "") });
      scheduleFlush(record);
    } catch {
      appendSystemLine(record, "无法解析一条日志数据");
    }
  });
  source.addEventListener("stream-error", (event) => {
    if (record.closed) return;
    let message = "日志流启动失败";
    try { message = JSON.parse(event.data).message || message; } catch { /* keep fallback */ }
    record.status = "error";
    setStreamState(record.statusElement, "error", "ERROR");
    appendSystemLine(record, message);
    source.close();
    updateGlobalState();
  });
  source.addEventListener("stream-end", (event) => {
    if (record.closed) return;
    let code = 0;
    try { code = JSON.parse(event.data).code ?? 0; } catch { /* keep fallback */ }
    record.status = "ended";
    setStreamState(record.statusElement, "ended", "ENDED");
    appendSystemLine(record, `日志流已结束，退出码 ${code}`);
    source.close();
    updateGlobalState();
  });
  source.onerror = () => {
    if (record.closed || record.status === "error" || record.status === "ended") return;
    record.status = "error";
    setStreamState(record.statusElement, "error", "DISCONNECTED");
    appendSystemLine(record, "日志流连接已中断");
    source.close();
    updateGlobalState();
  };
}

function renderServerOptions() {
  elements.serverSelect.replaceChildren();
  if (!state.servers.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "暂无服务器";
    elements.serverSelect.append(option);
    elements.serverSelect.disabled = true;
    return;
  }
  for (const server of state.servers) {
    const option = document.createElement("option");
    option.value = server.id;
    option.textContent = `${server.name} · ${server.host}`;
    option.disabled = !server.connected;
    option.title = `${server.username}@${server.host}:${server.port}${server.connected ? "" : "（未连接）"}`;
    elements.serverSelect.append(option);
  }
  elements.serverSelect.value = serverId;
  elements.serverSelect.disabled = !state.servers.some((server) => server.connected);
}

async function loadServers() {
  elements.serverSelect.disabled = true;
  const response = await fetch("/api/servers", { headers: { Accept: "application/json" } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || "服务器列表读取失败");
  state.servers = Array.isArray(payload.items) ? payload.items : [];
  let current = state.servers.find((server) => server.id === serverId && server.connected);
  if (!current) current = state.servers.find((server) => server.connected);
  if (current) {
    serverId = current.id;
    runtime = current.runtime === "docker" ? "docker" : "k8s";
    if (!space) space = current.space || "dt";
  }
  renderServerOptions();
  elements.runtimeLabel.textContent = runtime.toUpperCase();
  return current || null;
}

function renderSpaceOptions() {
  elements.spaceSelect.replaceChildren();
  for (const namespace of state.spaces) {
    const option = document.createElement("option");
    option.value = namespace;
    option.textContent = namespace;
    elements.spaceSelect.append(option);
  }
  elements.spaceSelect.value = space;
  elements.spaceSelect.disabled = !serverId || !state.spaces.length;
}

async function loadSpaces() {
  const version = state.contextVersion;
  elements.spaceSelect.disabled = true;
  try {
    const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/spaces?runtime=${encodeURIComponent(runtime)}`, {
      headers: { Accept: "application/json" },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || "Space 列表读取失败");
    if (version !== state.contextVersion) return;
    const spaces = Array.isArray(payload.items) ? payload.items.filter(Boolean) : [];
    state.spaces = [...new Set([space, ...spaces])];
  } catch (error) {
    if (version !== state.contextVersion) return;
    state.spaces = [space];
    showToast(error.message || "Space 列表读取失败，保留当前空间");
  }
  renderSpaceOptions();
}

function resetContextStreams() {
  for (const [pod, record] of [...state.streams]) {
    stopStream(pod);
    record.pane.remove();
  }
  elements.viewerMain.querySelector(".log-splitter")?.remove();
  state.availablePods = [];
  state.podListLoading = true;
  state.podListError = null;
  updateLayout();
  updateGlobalState();
  renderPodPicker();
  renderEmptyState();
  state.metricsData.clear();
  state.metricsSamples.clear();
  syncMetricsWithStreams();
}

async function switchServer(nextServerId) {
  if (!nextServerId || nextServerId === serverId) return;
  const server = state.servers.find((item) => item.id === nextServerId && item.connected);
  if (!server) {
    renderServerOptions();
    showToast("该服务器尚未连接");
    return;
  }
  resetContextStreams();
  state.contextVersion += 1;
  serverId = server.id;
  runtime = server.runtime === "docker" ? "docker" : "k8s";
  space = server.space || "dt";
  elements.runtimeLabel.textContent = runtime.toUpperCase();
  renderServerOptions();
  updateUrl();
  await loadSpaces();
  await loadAvailablePods();
  showToast(`已切换到 ${server.name} · ${space}`);
}

async function switchSpace(nextSpace) {
  if (!nextSpace || nextSpace === space) return;
  resetContextStreams();
  state.contextVersion += 1;
  space = nextSpace;
  renderSpaceOptions();
  updateUrl();
  await loadAvailablePods();
  showToast(`已切换到 Space：${space}`);
}

function setPodPickerOpen(open) {
  elements.podPickerMenu.hidden = !open;
  elements.podPickerButton.setAttribute("aria-expanded", String(open));
}

function addPod(pod) {
  if (state.streams.has(pod)) return true;
  if (state.streams.size >= 2) {
    showToast("最多同时查看 2 个 Pod，请先取消一个");
    return false;
  }
  connectStream(createPane(pod));
  updateLayout();
  updateUrl();
  updateGlobalState();
  renderPodPicker();
  syncMetricsWithStreams();
  return true;
}

function renderPodPicker() {
  const selectedNames = new Set(state.streams.keys());
  elements.podPickerSummary.textContent = `${selectedNames.size} / 2 已选择`;
  if (state.podListLoading) {
    elements.podPickerFilterLabel.textContent = "正在实时读取工作负载…";
  } else if (state.podListError) {
    elements.podPickerFilterLabel.textContent = state.podListError;
  } else {
    elements.podPickerFilterLabel.textContent = query
      ? `筛选“${query}” · ${state.availablePods.length} 个`
      : `共 ${state.availablePods.length} 个工作负载`;
  }

  const byName = new Map(state.availablePods.map((pod) => [pod.name, pod]));
  for (const pod of selectedNames) {
    if (!byName.has(pod)) byName.set(pod, { name: pod, status: "已打开", ready: "—" });
  }
  elements.podPickerOptions.replaceChildren();
  if (!byName.size) {
    const empty = document.createElement("div");
    empty.className = "pod-picker-empty";
    empty.textContent = state.podListError || "当前筛选条件下没有可选择的 Pod";
    elements.podPickerOptions.append(empty);
    return;
  }

  for (const pod of byName.values()) {
    const selected = selectedNames.has(pod.name);
    const option = document.createElement("label");
    option.className = `pod-picker-option${selected ? " is-selected" : ""}`;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected;
    checkbox.disabled = !selected && selectedNames.size >= 2;
    checkbox.setAttribute("aria-label", `${selected ? "取消" : "选择"} ${pod.name}`);
    const copy = document.createElement("span");
    copy.className = "pod-picker-option-copy";
    const name = document.createElement("strong");
    name.textContent = pod.name;
    const metadata = document.createElement("span");
    metadata.textContent = `${pod.status || "Unknown"} · READY ${pod.ready || "—"}`;
    copy.append(name, metadata);
    const selectionState = document.createElement("span");
    selectionState.className = "pod-picker-option-state";
    selectionState.textContent = selected ? "查看中" : (checkbox.disabled ? "已达上限" : "可选择");
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        if (!addPod(pod.name)) checkbox.checked = false;
      } else {
        closePane(pod.name);
      }
    });
    option.append(checkbox, copy, selectionState);
    elements.podPickerOptions.append(option);
  }
}

async function loadAvailablePods() {
  const version = state.contextVersion;
  state.podListLoading = true;
  state.podListError = null;
  renderPodPicker();
  try {
    const workloadParams = new URLSearchParams({ runtime, space, q: query, status });
    const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/workloads?${workloadParams}`, {
      headers: { Accept: "application/json" },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error?.message || `Pod 列表读取失败（HTTP ${response.status}）`);
    if (version !== state.contextVersion) return;
    state.availablePods = Array.isArray(payload.items) ? payload.items : [];
  } catch (error) {
    if (version !== state.contextVersion) return;
    state.podListError = error.message || "Pod 列表读取失败";
  } finally {
    if (version !== state.contextVersion) return;
    state.podListLoading = false;
    renderPodPicker();
  }
}

function setSearchMenuOpen(open) {
  elements.searchMenu.hidden = !open;
  elements.searchButton.setAttribute("aria-expanded", String(open));
  if (open) {
    setPodPickerOpen(false);
    window.requestAnimationFrame(() => {
      elements.searchKeyword.focus();
      elements.searchKeyword.select();
    });
  }
}

function syncSearchControls() {
  elements.searchKeyword.value = state.search.keyword;
  elements.searchBefore.value = String(state.search.before);
  elements.searchAfter.value = String(state.search.after);
  elements.searchCaseSensitive.checked = state.search.caseSensitive;
  elements.searchButton.classList.toggle("is-active", Boolean(state.search.keyword));
  elements.searchSummary.textContent = state.search.keyword
    ? `${state.search.keyword} · 前${state.search.before} 后${state.search.after}${state.search.caseSensitive ? " · Aa" : ""}`
    : "未启用";
  elements.searchButton.setAttribute(
    "aria-label",
    state.search.keyword
      ? `日志检索，当前关键词 ${state.search.keyword}，上文 ${state.search.before} 行，下文 ${state.search.after} 行`
      : "日志检索，未启用",
  );
}

function applySearchConfig() {
  state.search = normalizeSearchConfig({
    keyword: elements.searchKeyword.value,
    before: elements.searchBefore.value,
    after: elements.searchAfter.value,
    caseSensitive: elements.searchCaseSensitive.checked,
  });
  syncSearchControls();
  state.streams.forEach((record) => renderBufferedRecord(record));
  updateUrl();
  setSearchMenuOpen(false);
  if (state.search.keyword) {
    showToast(`已应用“${state.search.keyword}”：上文 ${state.search.before} 行，下文 ${state.search.after} 行`);
  } else {
    showToast("已清除日志检索，恢复显示完整日志");
  }
}

function clearSearchConfig() {
  elements.searchKeyword.value = "";
  elements.searchBefore.value = "2";
  elements.searchAfter.value = "2";
  elements.searchCaseSensitive.checked = false;
  applySearchConfig();
}

function closeAllStreams() {
  setMetricsOpen(false);
  for (const pod of [...state.streams.keys()]) stopStream(pod);
}

elements.metricsButton.addEventListener("click", () => setMetricsOpen(!state.metricsOpen));
elements.metricsRefreshButton.addEventListener("click", () => refreshMetrics());
elements.metricsCloseButton.addEventListener("click", () => setMetricsOpen(false));
elements.podPickerButton.addEventListener("click", (event) => {
  event.stopPropagation();
  setSearchMenuOpen(false);
  setPodPickerOpen(elements.podPickerMenu.hidden);
});
elements.podPickerMenu.addEventListener("click", (event) => event.stopPropagation());
elements.searchButton.addEventListener("click", (event) => {
  event.stopPropagation();
  setSearchMenuOpen(elements.searchMenu.hidden);
});
elements.searchMenu.addEventListener("click", (event) => event.stopPropagation());
elements.searchMenu.addEventListener("submit", (event) => {
  event.preventDefault();
  applySearchConfig();
});
elements.searchClear.addEventListener("click", clearSearchConfig);
elements.serverSelect.addEventListener("change", () => {
  switchServer(elements.serverSelect.value).catch((error) => {
    showToast(error.message || "服务器切换失败");
    renderServerOptions();
  });
});
elements.spaceSelect.addEventListener("change", () => {
  switchSpace(elements.spaceSelect.value).catch((error) => {
    showToast(error.message || "Space 切换失败");
    renderSpaceOptions();
  });
});
document.addEventListener("click", (event) => {
  if (!elements.podPicker.contains(event.target)) setPodPickerOpen(false);
  if (!elements.searchControl.contains(event.target)) setSearchMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setPodPickerOpen(false);
    setSearchMenuOpen(false);
    if (state.metricsOpen) setMetricsOpen(false);
  }
});

document.querySelectorAll("[data-layout]").forEach((button) => {
  button.addEventListener("click", () => {
    state.layout = button.dataset.layout;
    updateLayout();
  });
});

function setFontSize(nextSize) {
  state.fontSize = Math.max(13, Math.min(22, nextSize));
  document.documentElement.style.setProperty("--log-font-size", `${state.fontSize}px`);
  elements.fontSizeLabel.textContent = `${state.fontSize}px`;
  elements.fontDecrease.disabled = state.fontSize <= 13;
  elements.fontIncrease.disabled = state.fontSize >= 22;
}

elements.fontDecrease.addEventListener("click", () => setFontSize(state.fontSize - 1));
elements.fontIncrease.addEventListener("click", () => setFontSize(state.fontSize + 1));
elements.closeViewer.addEventListener("click", () => {
  closeAllStreams();
  window.location.replace("/");
});
window.addEventListener("beforeunload", closeAllStreams);

setFontSize(16);
syncSearchControls();
renderMetrics();

async function initializeViewer() {
  let server;
  try {
    server = await loadServers();
  } catch (error) {
    setStreamState(elements.globalState, "error", "SERVER ERROR");
    state.podListLoading = false;
    state.podListError = error.message || "服务器列表读取失败";
    renderServerOptions();
    renderSpaceOptions();
    renderPodPicker();
    renderEmptyState();
    return;
  }
  if (!server) {
    setStreamState(elements.globalState, "error", "NO CONNECTION");
    state.podListLoading = false;
    state.podListError = "没有已连接的服务器";
    renderSpaceOptions();
    renderPodPicker();
    renderEmptyState();
    return;
  }

  await loadSpaces();
  const initialPods = serverId === initialServerId ? pods : [];
  for (const pod of initialPods) connectStream(createPane(pod));
  updateLayout();
  updateGlobalState();
  renderPodPicker();
  if (!initialPods.length) renderEmptyState();
  syncMetricsWithStreams();
  updateUrl();
  await loadAvailablePods();
}

initializeViewer();

}

if (typeof document !== "undefined") startLogViewer();
