const ICONS = {
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7.5h7l2-2h9v13H3z"/></svg>',
  root: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16v11H4zM8 8V5h8v3"/></svg>',
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="6" rx="1"/><rect x="4" y="14" width="16" height="6" rx="1"/><path d="M8 7h.01M8 17h.01M12 7h5M12 17h5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M9 7V4h6v3M8 10v7M12 10v7M16 10v7M6 7l1 13h10l1-13"/></svg>',
};

const IS_STATIC_FILE = window.location.protocol === "file:";
let workloadQueryTimer = null;
let workloadRequestSerial = 0;

const state = {
  directories: [
    { id: "root", name: "默认根目录", isRoot: true },
    { id: "production", name: "生产环境" },
    { id: "staging", name: "预发布环境" },
    { id: "development", name: "开发环境" },
  ],
  servers: [
    {
      id: "srv-api-prod",
      directoryId: "production",
      name: "api-prod-sh-01",
      host: "10.24.18.42",
      port: 22,
      username: "ops",
      runtime: "k8s",
      space: "dt",
      connected: true,
      demo: true,
    },
    {
      id: "srv-worker-prod",
      directoryId: "production",
      name: "worker-prod-sh-02",
      host: "10.24.18.43",
      port: 22,
      username: "deployer",
      runtime: "docker",
      space: "workers",
      connected: false,
      demo: true,
    },
    {
      id: "srv-staging",
      directoryId: "staging",
      name: "api-staging-01",
      host: "10.18.7.21",
      port: 22,
      username: "ops",
      runtime: "k8s",
      space: "staging",
      connected: true,
      demo: true,
    },
    {
      id: "srv-dev",
      directoryId: "development",
      name: "docker-dev-01",
      host: "192.168.6.18",
      port: 2222,
      username: "developer",
      runtime: "docker",
      space: "dev-services",
      connected: true,
      demo: true,
    },
  ],
  selectedDirectoryId: "production",
  selectedServerId: "srv-api-prod",
  runtime: "k8s",
  space: "dt",
  podFilter: "customer",
  statusFilter: "all",
  selectedLogPodNames: [],
  pendingDeleteServerId: null,
  pendingConnectServerId: null,
  liveApi: false,
  livePods: [],
  queryLoading: false,
  queryError: null,
};

const spacesByRuntime = {
  k8s: ["dt", "staging", "platform", "observability", "kube-system"],
  docker: ["workers", "dev-services", "shared", "monitoring"],
};

const podsByRuntime = {
  k8s: {
    dt: [
      { name: "supcon-agentcustomer-deployment-688c5b8966-fw4qd", status: "Running", ready: "1/1", restarts: 0, age: "63d" },
      { name: "supcon-customerseniorvoice-deployment-6f94d99855-llv47", status: "Running", ready: "1/1", restarts: 0, age: "34d" },
      { name: "supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd", status: "Running", ready: "0/1", restarts: 0, age: "56m" },
      { name: "supcon-hgt-chat-customer-deployment-7cb97c7b97-qvg42", status: "Running", ready: "0/1", restarts: 0, age: "56m" },
      { name: "order-api-6c7cdcb85f-vq8nw", status: "Running", ready: "2/2", restarts: 0, age: "11d 3h", node: "node-sh-03", ip: "10.2.3.11" },
      { name: "payment-worker-78bc765d96-p4mcc", status: "Pending", ready: "0/1", restarts: 0, age: "4m 20s", node: "node-sh-06", ip: "—" },
      { name: "notification-api-5c89d7bf6f-z8j2l", status: "Running", ready: "1/1", restarts: 2, age: "8d 21h", node: "node-sh-02", ip: "10.2.2.44" },
    ],
    staging: [
      { name: "customer-api-6cb96d5c9f-s8xkm", status: "Running", ready: "1/1", restarts: 0, age: "18h 32m", node: "node-stg-01", ip: "10.8.1.14" },
      { name: "order-api-56c49b8b7c-j5vfn", status: "Running", ready: "1/1", restarts: 0, age: "18h 28m", node: "node-stg-02", ip: "10.8.2.19" },
      { name: "customer-e2e-28951380-n4ltq", status: "Failed", ready: "0/1", restarts: 0, age: "3h 17m", node: "node-stg-02", ip: "10.8.2.28" },
    ],
    platform: [
      { name: "config-center-79db6cb77f-2qfng", status: "Running", ready: "1/1", restarts: 0, age: "21d 8h", node: "node-sh-01", ip: "10.2.1.10" },
      { name: "gateway-6d85db4fc8-b6kpt", status: "Running", ready: "2/2", restarts: 1, age: "14d 5h", node: "node-sh-03", ip: "10.2.3.21" },
    ],
    observability: [
      { name: "loki-0", status: "Running", ready: "1/1", restarts: 0, age: "32d 1h", node: "node-sh-01", ip: "10.2.1.7" },
      { name: "prometheus-server-6849f79cd9-g6kxz", status: "Running", ready: "2/2", restarts: 0, age: "32d 1h", node: "node-sh-02", ip: "10.2.2.8" },
    ],
    "kube-system": [
      { name: "coredns-76f75df574-8z9jf", status: "Running", ready: "1/1", restarts: 0, age: "88d 4h", node: "node-sh-01", ip: "10.2.1.2" },
      { name: "metrics-server-5d875656f5-q74zp", status: "Running", ready: "1/1", restarts: 3, age: "88d 4h", node: "node-sh-03", ip: "10.2.3.4" },
    ],
  },
  docker: {
    workers: [
      { name: "customer-event-worker-01", status: "Running", ready: "healthy", restarts: 0, age: "13d 6h", node: "docker-sh-02", ip: "172.19.0.4" },
      { name: "customer-event-worker-02", status: "Running", ready: "healthy", restarts: 0, age: "13d 6h", node: "docker-sh-02", ip: "172.19.0.5" },
      { name: "invoice-worker-01", status: "Running", ready: "healthy", restarts: 2, age: "9d 11h", node: "docker-sh-02", ip: "172.19.0.8" },
    ],
    "dev-services": [
      { name: "customer-api-dev", status: "Running", ready: "healthy", restarts: 0, age: "2h 18m", node: "docker-dev-01", ip: "172.22.0.4" },
      { name: "postgres-dev", status: "Running", ready: "healthy", restarts: 0, age: "5d 2h", node: "docker-dev-01", ip: "172.22.0.2" },
    ],
    shared: [
      { name: "redis-shared", status: "Running", ready: "healthy", restarts: 0, age: "41d 8h", node: "docker-shared-01", ip: "172.28.0.2" },
      { name: "nginx-edge", status: "Running", ready: "healthy", restarts: 1, age: "41d 8h", node: "docker-shared-01", ip: "172.28.0.3" },
    ],
    monitoring: [
      { name: "grafana", status: "Running", ready: "healthy", restarts: 0, age: "22d 3h", node: "docker-mon-01", ip: "172.24.0.5" },
      { name: "node-exporter", status: "Running", ready: "healthy", restarts: 0, age: "22d 3h", node: "docker-mon-01", ip: "172.24.0.6" },
    ],
  },
};

const elements = {
  directoryTree: document.querySelector("#directoryTree"),
  serverStrip: document.querySelector("#serverStrip"),
  workspaceTitle: document.querySelector("#workspaceTitle"),
  breadcrumbDirectory: document.querySelector("#breadcrumbDirectory"),
  serverCountLabel: document.querySelector("#serverCountLabel"),
  connectedCountLabel: document.querySelector("#connectedCountLabel"),
  serverSectionMeta: document.querySelector("#serverSectionMeta"),
  sidebarStatus: document.querySelector("#sidebarStatus"),
  emptyConsole: document.querySelector("#emptyConsole"),
  connectedConsole: document.querySelector("#connectedConsole"),
  connectedServerName: document.querySelector("#connectedServerName"),
  connectedHost: document.querySelector("#connectedHost"),
  runtimeSelect: document.querySelector("#runtimeSelect"),
  spaceSelect: document.querySelector("#spaceSelect"),
  podSearchInput: document.querySelector("#podSearchInput"),
  statusSelect: document.querySelector("#statusSelect"),
  podTableBody: document.querySelector("#podTableBody"),
  resultSummaryText: document.querySelector("#resultSummaryText"),
  displayCap: document.querySelector("#displayCap"),
  workloadError: document.querySelector("#workloadError"),
  logLimitNotice: document.querySelector("#logLimitNotice"),
  logGrid: document.querySelector("#logGrid"),
  logsEmpty: document.querySelector("#logsEmpty"),
  selectedLogCount: document.querySelector("#selectedLogCount"),
  openLogViewerButton: document.querySelector("#openLogViewerButton"),
  refreshButton: document.querySelector("#refreshButton"),
  commandPreview: document.querySelector("#commandPreview"),
  copyCommandButton: document.querySelector("#copyCommandButton"),
  deleteServerModal: document.querySelector("#deleteServerModal"),
  deleteServerForm: document.querySelector("#deleteServerForm"),
  deleteServerName: document.querySelector("#deleteServerName"),
  apiStatusPill: document.querySelector("#apiStatusPill"),
  apiStatusText: document.querySelector("#apiStatusText"),
  apiModeNotice: document.querySelector("#apiModeNotice"),
  directoryModal: document.querySelector("#directoryModal"),
  directoryForm: document.querySelector("#directoryForm"),
  directoryNameInput: document.querySelector("#directoryNameInput"),
  serverModal: document.querySelector("#serverModal"),
  serverForm: document.querySelector("#serverForm"),
  serverTargetDirectory: document.querySelector("#serverTargetDirectory"),
  authTypeSelect: document.querySelector("#authTypeSelect"),
  credentialLabel: document.querySelector("#credentialLabel"),
  credentialInput: document.querySelector("#credentialInput"),
  credentialModal: document.querySelector("#credentialModal"),
  credentialForm: document.querySelector("#credentialForm"),
  credentialServerName: document.querySelector("#credentialServerName"),
  reconnectCredentialLabel: document.querySelector("#reconnectCredentialLabel"),
  reconnectCredentialInput: document.querySelector("#reconnectCredentialInput"),
  toastRegion: document.querySelector("#toastRegion"),
};

function selectedDirectory() {
  return state.directories.find((directory) => directory.id === state.selectedDirectoryId);
}

function selectedServer() {
  return state.servers.find((server) => server.id === state.selectedServerId);
}

function serversForSelectedDirectory() {
  if (state.selectedDirectoryId === "root") return state.servers;
  return state.servers.filter((server) => server.directoryId === state.selectedDirectoryId);
}

async function apiRequest(path, options = {}) {
  const requestOptions = { ...options, headers: { ...(options.headers || {}) } };
  if (options.body) requestOptions.headers["Content-Type"] = "application/json";
  const response = await fetch(path, requestOptions);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error?.message || `请求失败（HTTP ${response.status}）`);
    error.code = payload.error?.code || "HTTP_ERROR";
    error.status = response.status;
    throw error;
  }
  return payload;
}

function setApiModeUi(mode, message) {
  elements.apiStatusPill.classList.toggle("live", mode === "live");
  elements.apiStatusPill.classList.toggle("offline", mode === "offline");
  elements.apiStatusText.textContent = message;
  elements.apiModeNotice.hidden = mode === "live";
}

async function initializeLiveMode() {
  if (IS_STATIC_FILE) {
    setApiModeUi("offline", "静态演示");
    elements.apiModeNotice.hidden = false;
    return;
  }

  try {
    await apiRequest("/api/health");
    const result = await apiRequest("/api/servers");
    state.liveApi = true;
    state.servers = result.items.map((server) => ({ ...server, demo: false, registered: true, credential: "" }));
    state.selectedDirectoryId = state.servers[0]?.directoryId || "production";
    state.selectedServerId = state.servers[0]?.id || null;
    state.livePods = [];
    setApiModeUi("live", "实时服务");
    syncSelectedServerState();
    renderAll();
    if (selectedServer()?.connected) await fetchLiveWorkloads();
  } catch (error) {
    state.liveApi = false;
    setApiModeUi("offline", "服务未启动");
    elements.apiModeNotice.hidden = false;
    showToast(`实时服务不可用：${error.message}`, "warning");
  }
}

function renderDirectoryTree() {
  const root = state.directories.find((directory) => directory.isRoot);
  const children = state.directories.filter((directory) => !directory.isRoot);
  elements.directoryTree.innerHTML = `
    <button class="directory-item ${state.selectedDirectoryId === "root" ? "active" : ""}" data-directory-id="root" type="button">
      ${ICONS.root}<span>${root.name}</span><span class="count">${state.servers.length}</span>
    </button>
    <div class="tree-root-label">${ICONS.folder}<span>环境分组</span><span>${children.length}</span></div>
    <div class="tree-children">
      ${children.map((directory) => {
        const count = state.servers.filter((server) => server.directoryId === directory.id).length;
        return `
          <button class="directory-item ${state.selectedDirectoryId === directory.id ? "active" : ""}" data-directory-id="${directory.id}" type="button">
            ${ICONS.folder}<span>${escapeHtml(directory.name)}</span><span class="count">${count}</span>
          </button>`;
      }).join("")}
    </div>`;

  elements.directoryTree.querySelectorAll("[data-directory-id]").forEach((button) => {
    button.addEventListener("click", () => {
      state.selectedDirectoryId = button.dataset.directoryId;
      const availableServers = serversForSelectedDirectory();
      state.selectedServerId = availableServers[0]?.id ?? null;
      syncSelectedServerState();
      renderAll();
      if (state.liveApi && selectedServer()?.connected) fetchLiveWorkloads();
    });
  });
}

function renderWorkspaceHeader() {
  const directory = selectedDirectory();
  const servers = serversForSelectedDirectory();
  const connectedCount = servers.filter((server) => server.connected).length;
  elements.workspaceTitle.textContent = directory.name;
  elements.breadcrumbDirectory.textContent = directory.name;
  elements.serverCountLabel.textContent = `${servers.length} 台服务器`;
  elements.connectedCountLabel.textContent = `${connectedCount} 个活跃连接`;
  elements.serverSectionMeta.textContent = servers.length ? "选择一个服务以查看工作负载" : "当前目录还没有 SSH 服务";
  elements.serverTargetDirectory.textContent = directory.name;

  const onlineCount = state.servers.filter((server) => server.connected).length;
  elements.sidebarStatus.textContent = `${onlineCount} / ${state.servers.length} 服务在线`;
}

function renderServers() {
  const servers = serversForSelectedDirectory();
  if (!servers.length) {
    elements.serverStrip.innerHTML = `<div class="no-servers-card">当前目录为空 <button type="button" data-empty-add>立即新增服务 →</button></div>`;
    elements.serverStrip.querySelector("[data-empty-add]").addEventListener("click", openServerModal);
    return;
  }

  elements.serverStrip.innerHTML = servers.map((server) => `
    <article class="server-card ${server.id === state.selectedServerId ? "active" : ""}" data-server-id="${server.id}" tabindex="0" aria-label="${escapeHtml(server.name)}">
      <div class="server-icon">${ICONS.server}</div>
      <div class="server-details">
        <strong>${escapeHtml(server.name)}</strong>
        <span>${escapeHtml(server.username)}@${escapeHtml(server.host)}:${server.port}</span>
      </div>
      <div class="server-card-action">
        <span class="type-badge">${server.runtime === "k8s" ? "K8S" : "DOCKER"}</span>
        <div class="server-card-buttons">
          <button class="connect-button ${server.connected ? "connected" : ""}" type="button" data-connect-id="${server.id}">
            ${server.connected ? "断开" : (server.registered && !server.hasCredential && !server.credential ? "认证并连接" : "连接")}
          </button>
          <button class="delete-server-button" type="button" data-delete-id="${server.id}" aria-label="删除连接 ${escapeHtml(server.name)}" title="删除连接信息">
            ${ICONS.trash}
          </button>
        </div>
      </div>
    </article>`).join("");

  elements.serverStrip.querySelectorAll("[data-server-id]").forEach((card) => {
    const select = () => {
      state.selectedServerId = card.dataset.serverId;
      syncSelectedServerState();
      renderAll();
      if (state.liveApi && selectedServer()?.connected) fetchLiveWorkloads();
    };
    card.addEventListener("click", (event) => {
      if (!event.target.closest("[data-connect-id], [data-delete-id]")) select();
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") select();
    });
  });

  elements.serverStrip.querySelectorAll("[data-connect-id]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleConnection(button.dataset.connectId, button);
    });
  });

  elements.serverStrip.querySelectorAll("[data-delete-id]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      openDeleteServerModal(button.dataset.deleteId);
    });
  });
}

function openCredentialModal(server) {
  state.pendingConnectServerId = server.id;
  const passwordMode = server.authType !== "key";
  elements.credentialServerName.textContent = server.name;
  elements.reconnectCredentialLabel.textContent = passwordMode ? "SSH 密码" : "私钥文件绝对路径或私钥正文";
  elements.reconnectCredentialInput.type = passwordMode ? "password" : "text";
  elements.reconnectCredentialInput.placeholder = passwordMode ? "输入 SSH 密码" : "例如 C:\\Users\\you\\.ssh\\id_rsa";
  elements.credentialForm.reset();
  elements.credentialModal.showModal();
  window.setTimeout(() => elements.reconnectCredentialInput.focus(), 0);
}

async function toggleConnection(serverId, button = null) {
  const server = state.servers.find((item) => item.id === serverId);
  if (!server) return;
  state.selectedServerId = serverId;

  if (state.liveApi) {
    if (!server.connected && !server.credential && !server.hasCredential) {
      openCredentialModal(server);
      return;
    }
    if (button) button.disabled = true;
    try {
      if (server.connected) {
        await apiRequest(`/api/servers/${encodeURIComponent(server.id)}/connect`, { method: "DELETE" });
        server.connected = false;
        state.livePods = [];
        state.selectedLogPodNames = [];
        showToast(`已断开 ${server.name}`, "warning");
        renderAll();
        return;
      }

      if (button) button.textContent = "连接中";
      const result = await apiRequest(`/api/servers/${encodeURIComponent(server.id)}/connect`, {
        method: "POST",
        body: JSON.stringify({
          directoryId: server.directoryId,
          name: server.name,
          host: server.host,
          port: server.port,
          username: server.username,
          authType: server.authType,
          credential: server.credential,
          runtime: server.runtime,
          space: server.space,
        }),
      });
      Object.assign(server, result.item, { registered: true, credential: "" });
      syncSelectedServerState();
      renderAll();
      showToast(`SSH 连接成功：${server.name}`);
      await fetchLiveWorkloads();
    } catch (error) {
      server.connected = false;
      if (error.code === "CREDENTIAL_REQUIRED") {
        server.hasCredential = false;
        renderAll();
        openCredentialModal(server);
        return;
      }
      renderAll();
      showToast(error.message, "warning");
    }
    return;
  }

  if (server.connected) {
    server.connected = false;
    showToast(`已断开 ${server.name}`, "warning");
    renderAll();
    return;
  }

  if (button) {
    button.textContent = "连接中";
    button.disabled = true;
  }
  window.setTimeout(() => {
    server.connected = true;
    syncSelectedServerState();
    renderAll();
    showToast(`SSH 连接成功：${server.name}`);
  }, 650);
}

function openDeleteServerModal(serverId) {
  const server = state.servers.find((item) => item.id === serverId);
  if (!server) return;
  state.pendingDeleteServerId = serverId;
  elements.deleteServerName.textContent = server.name;
  elements.deleteServerModal.showModal();
}

function syncSelectedServerState() {
  const server = selectedServer();
  if (!server) return;
  state.runtime = server.runtime;
  state.space = spacesByRuntime[state.runtime].includes(server.space) ? server.space : spacesByRuntime[state.runtime][0];
  state.podFilter = "customer";
  state.statusFilter = "all";
  state.selectedLogPodNames = [];
  state.livePods = [];
  state.queryError = null;
}

function renderConsole() {
  const server = selectedServer();
  const connected = Boolean(server?.connected);
  elements.emptyConsole.hidden = connected;
  elements.connectedConsole.hidden = !connected;
  if (!connected) return;

  elements.connectedServerName.textContent = server.name;
  elements.connectedHost.textContent = `${server.host}:${server.port}`;
  elements.runtimeSelect.value = state.runtime;
  renderSpaceOptions();
  elements.podSearchInput.value = state.podFilter;
  elements.statusSelect.value = state.statusFilter;
  renderPodsAndLogs();
}

function renderSpaceOptions() {
  elements.spaceSelect.innerHTML = spacesByRuntime[state.runtime]
    .map((space) => `<option value="${space}">${space}</option>`)
    .join("");
  if (!spacesByRuntime[state.runtime].includes(state.space)) {
    state.space = spacesByRuntime[state.runtime][0];
  }
  elements.spaceSelect.value = state.space;
}

function getFilteredPods() {
  const pods = state.liveApi ? state.livePods : (podsByRuntime[state.runtime]?.[state.space] ?? []);
  const searchTerm = state.podFilter.trim().toLowerCase();
  return pods.filter((pod) => {
    const matchesSearch = !searchTerm || pod.name.toLowerCase().includes(searchTerm);
    const matchesStatus = state.statusFilter === "all" || pod.status === state.statusFilter;
    return matchesSearch && matchesStatus;
  });
}

function scheduleLiveWorkloadFetch(delay = 350) {
  if (!state.liveApi || !selectedServer()?.connected) return;
  clearTimeout(workloadQueryTimer);
  workloadQueryTimer = window.setTimeout(fetchLiveWorkloads, delay);
}

async function fetchLiveWorkloads() {
  const server = selectedServer();
  if (!state.liveApi || !server?.connected) return;
  const requestSerial = ++workloadRequestSerial;
  state.queryLoading = true;
  state.queryError = null;
  renderPodsAndLogs();
  try {
    const params = new URLSearchParams({
      runtime: state.runtime,
      space: state.space,
      q: state.podFilter.trim(),
      status: state.statusFilter,
    });
    const result = await apiRequest(`/api/servers/${encodeURIComponent(server.id)}/workloads?${params}`);
    if (requestSerial !== workloadRequestSerial) return;
    state.livePods = result.items;
    state.queryLoading = false;
    state.queryError = null;
    state.lastFetchedAt = result.fetchedAt;
    renderPodsAndLogs();
  } catch (error) {
    if (requestSerial !== workloadRequestSerial) return;
    state.livePods = [];
    state.selectedLogPodNames = [];
    state.queryLoading = false;
    state.queryError = error.message;
    renderPodsAndLogs();
  }
}

function renderPodsAndLogs() {
  const pods = getFilteredPods();
  const noun = state.runtime === "k8s" ? "Pod" : "容器";
  elements.commandPreview.textContent = buildQueryCommand();
  elements.workloadError.hidden = !state.queryError;
  elements.workloadError.querySelector("span").textContent = state.queryError || "";

  if (state.queryLoading) {
    elements.resultSummaryText.textContent = "正在实时查询远端工作负载…";
    elements.displayCap.hidden = true;
    elements.podTableBody.innerHTML = `<tr><td class="table-loading" colspan="6"><span><i></i>正在通过 SSH 执行 kubectl，请稍候</span></td></tr>`;
    return;
  }

  const visibleLogPods = syncSelectedLogPods(pods);
  elements.resultSummaryText.textContent = `匹配到 ${pods.length} 个 ${noun}`;
  elements.displayCap.hidden = pods.length <= 2;

  if (!pods.length) {
    elements.podTableBody.innerHTML = `<tr><td class="table-empty" colspan="6">没有符合当前筛选条件的工作负载</td></tr>`;
  } else {
    elements.podTableBody.innerHTML = pods.map((pod) => {
      const isSelected = state.selectedLogPodNames.includes(pod.name);
      return `
      <tr class="${isSelected ? "in-log" : ""}">
        <td title="${escapeHtml(pod.name)}">${highlightPodName(pod.name, state.podFilter)}</td>
        <td><span class="pod-ready ${pod.ready.startsWith("0/") ? "not-ready" : ""}">${pod.ready}</span></td>
        <td><span class="pod-status ${pod.status.toLowerCase()}"><i></i>${pod.status}</span></td>
        <td>${pod.restarts}</td>
        <td>${pod.age}</td>
        <td><button class="view-log-button" type="button" data-pod-name="${escapeHtml(pod.name)}">查看日志</button></td>
      </tr>`;
    }).join("");
  }

  elements.podTableBody.querySelectorAll("[data-pod-name]").forEach((button) => {
    button.addEventListener("click", () => {
      const podName = button.dataset.podName;
      navigateToLogViewer([podName]);
    });
  });

  renderLogs(visibleLogPods, pods.length);
}

function syncSelectedLogPods(pods) {
  const availableNames = new Set(pods.map((pod) => pod.name));
  state.selectedLogPodNames = state.selectedLogPodNames.filter((name) => availableNames.has(name));
  return state.selectedLogPodNames
    .map((name) => pods.find((pod) => pod.name === name))
    .filter(Boolean);
}

function highlightPodName(name, keyword) {
  const term = keyword.trim();
  if (!term) return escapeHtml(name);
  const index = name.toLowerCase().indexOf(term.toLowerCase());
  if (index < 0) return escapeHtml(name);
  const before = name.slice(0, index);
  const match = name.slice(index, index + term.length);
  const after = name.slice(index + term.length);
  return `${escapeHtml(before)}<mark>${escapeHtml(match)}</mark>${escapeHtml(after)}`;
}

function buildQueryCommand() {
  const space = shellQuote(state.space);
  const keyword = state.podFilter.trim();
  if (state.runtime === "k8s") {
    return keyword
      ? `kubectl get pod -n ${space} | grep ${shellQuote(keyword)}`
      : `kubectl get pod -n ${space}`;
  }
  return keyword
    ? `docker ps --filter ${shellQuote(`name=${keyword}`)}`
    : "docker ps";
}

function shellQuote(value) {
  const text = String(value);
  if (/^[a-zA-Z0-9._-]+$/.test(text)) return text;
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function buildLogCommand(podName) {
  if (state.runtime === "k8s") {
    return `kubectl logs -f -n ${shellQuote(state.space)} ${shellQuote(podName)} --tail 500`;
  }
  return `docker logs -f --tail 500 ${shellQuote(podName)}`;
}

function renderLogs(pods, totalCount) {
  elements.logLimitNotice.hidden = totalCount <= 2;
  if (totalCount > 2) {
    elements.logLimitNotice.querySelector("span").textContent = `当前选择 ${pods.length} / ${totalCount} 个工作负载；日志大屏支持左右、上下布局和字体缩放。`;
  }
  elements.selectedLogCount.textContent = String(pods.length);
  elements.openLogViewerButton.disabled = !state.liveApi || pods.length === 0;
  elements.openLogViewerButton.title = state.liveApi ? "在当前页面进入实时日志大屏" : "实时服务启动后可打开日志大屏";
  elements.logGrid.hidden = pods.length === 0;
  elements.logsEmpty.hidden = pods.length !== 0;
  elements.logsEmpty.querySelector("strong").textContent = totalCount ? "暂未选择日志" : "没有可选择的工作负载";
  elements.logsEmpty.querySelector("p").textContent = totalCount
    ? "点击工作负载列表中的“选择日志”，最多可选择 2 个。"
    : "调整 Pod 名称或状态筛选条件后重试。";
  elements.logGrid.classList.toggle("single", pods.length === 1);
  elements.logGrid.innerHTML = pods.map((pod, podIndex) => {
    const logCommand = buildLogCommand(pod.name);
    return `
      <article class="log-selection-card">
        <span class="log-selection-index">0${podIndex + 1}</span>
        <div class="log-selection-copy">
          <span>READY FOR LIVE TAIL</span>
          <strong>${escapeHtml(pod.name)}</strong>
          <code title="${escapeHtml(logCommand)}">${escapeHtml(logCommand)}</code>
        </div>
        <span class="log-selection-state"><i></i> 已选择</span>
      </article>`;
  }).join("");
}

function renderAll() {
  renderDirectoryTree();
  renderWorkspaceHeader();
  renderServers();
  renderConsole();
}

function openServerModal() {
  elements.serverTargetDirectory.textContent = selectedDirectory().name;
  elements.serverForm.reset();
  elements.serverForm.elements.port.value = 22;
  elements.serverForm.elements.username.value = "ops";
  elements.serverForm.elements.space.value = "dt";
  elements.serverForm.elements.authType.value = "password";
  elements.credentialLabel.textContent = "SSH 密码";
  elements.credentialInput.placeholder = "输入 SSH 密码";
  elements.serverModal.showModal();
  window.setTimeout(() => elements.serverForm.elements.name.focus(), 0);
}

function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.innerHTML = `<i></i><span>${escapeHtml(message)}</span>`;
  elements.toastRegion.append(toast);
  window.setTimeout(() => toast.remove(), 3200);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

document.querySelector("#newDirectoryButton").addEventListener("click", () => {
  elements.directoryForm.reset();
  elements.directoryModal.showModal();
  window.setTimeout(() => elements.directoryNameInput.focus(), 0);
});

document.querySelector("#newServerButton").addEventListener("click", openServerModal);

elements.directoryForm.addEventListener("submit", (event) => {
  const submitter = event.submitter;
  if (submitter?.value === "cancel") return;
  event.preventDefault();
  const name = elements.directoryNameInput.value.trim();
  if (!name) return;
  const id = `directory-${Date.now()}`;
  state.directories.push({ id, name });
  state.selectedDirectoryId = id;
  state.selectedServerId = null;
  elements.directoryModal.close();
  renderAll();
  showToast(`目录「${name}」创建成功`);
});

elements.serverForm.addEventListener("submit", async (event) => {
  const submitter = event.submitter;
  if (submitter?.value === "cancel") return;
  event.preventDefault();
  const formData = new FormData(elements.serverForm);
  const targetDirectory = state.selectedDirectoryId;
  const server = {
    id: `server-${Date.now()}`,
    directoryId: targetDirectory,
    name: formData.get("name").trim(),
    host: formData.get("host").trim(),
    port: Number(formData.get("port")),
    username: formData.get("username").trim(),
    authType: formData.get("authType"),
    credential: formData.get("credential"),
    runtime: formData.get("runtime"),
    space: formData.get("space").trim(),
    connected: false,
    registered: false,
    demo: false,
  };
  if (state.liveApi) {
    try {
      const result = await apiRequest(`/api/servers/${encodeURIComponent(server.id)}`, {
        method: "PUT",
        body: JSON.stringify({
          directoryId: server.directoryId,
          name: server.name,
          host: server.host,
          port: server.port,
          username: server.username,
          authType: server.authType,
          runtime: server.runtime,
          space: server.space,
        }),
      });
      Object.assign(server, result.item, { registered: true });
    } catch (error) {
      showToast(`保存连接失败：${error.message}`, "warning");
      return;
    }
  }
  state.servers.push(server);
  state.selectedServerId = server.id;
  syncSelectedServerState();
  elements.serverModal.close();
  renderAll();
  showToast(`SSH 服务「${server.name}」保存成功`);
});

elements.deleteServerForm.addEventListener("submit", async (event) => {
  if (event.submitter?.value !== "confirm") {
    state.pendingDeleteServerId = null;
    return;
  }

  event.preventDefault();
  const server = state.servers.find((item) => item.id === state.pendingDeleteServerId);
  if (!server) return;
  if (state.liveApi && server.registered) {
    try {
      await apiRequest(`/api/servers/${encodeURIComponent(server.id)}`, { method: "DELETE" });
    } catch (error) {
      showToast(`删除失败：${error.message}`, "warning");
      return;
    }
  }
  const deletingSelectedServer = server.id === state.selectedServerId;
  state.servers = state.servers.filter((item) => item.id !== server.id);
  state.pendingDeleteServerId = null;

  if (deletingSelectedServer) {
    const remainingServers = serversForSelectedDirectory();
    state.selectedServerId = remainingServers[0]?.id ?? null;
    state.selectedLogPodNames = [];
    syncSelectedServerState();
  }

  elements.deleteServerModal.close("confirm");
  renderAll();
  showToast(`连接信息「${server.name}」已删除`, "warning");
});

elements.authTypeSelect.addEventListener("change", () => {
  const passwordMode = elements.authTypeSelect.value === "password";
  elements.credentialLabel.textContent = passwordMode ? "SSH 密码" : "私钥文件绝对路径";
  elements.credentialInput.placeholder = passwordMode ? "输入 SSH 密码" : "例如 C:\\Users\\you\\.ssh\\id_rsa";
});

elements.credentialForm.addEventListener("submit", async (event) => {
  if (event.submitter?.value !== "connect") {
    state.pendingConnectServerId = null;
    return;
  }
  event.preventDefault();
  const server = state.servers.find((item) => item.id === state.pendingConnectServerId);
  if (!server) return;
  server.credential = elements.reconnectCredentialInput.value;
  state.pendingConnectServerId = null;
  elements.credentialModal.close("connect");
  renderAll();
  await toggleConnection(server.id, elements.serverStrip.querySelector(`[data-connect-id="${server.id}"]`));
});

elements.runtimeSelect.addEventListener("change", () => {
  state.runtime = elements.runtimeSelect.value;
  state.space = spacesByRuntime[state.runtime][0];
  state.selectedLogPodNames = [];
  state.livePods = [];
  renderSpaceOptions();
  if (state.liveApi) fetchLiveWorkloads(); else renderPodsAndLogs();
  showToast(`已切换至 ${state.runtime === "k8s" ? "Kubernetes" : "Docker"}`);
});

elements.spaceSelect.addEventListener("change", () => {
  state.space = elements.spaceSelect.value;
  state.selectedLogPodNames = [];
  state.livePods = [];
  if (state.liveApi) fetchLiveWorkloads(); else renderPodsAndLogs();
});

elements.podSearchInput.addEventListener("input", () => {
  state.podFilter = elements.podSearchInput.value;
  elements.commandPreview.textContent = buildQueryCommand();
  if (state.liveApi) scheduleLiveWorkloadFetch(); else renderPodsAndLogs();
});

elements.statusSelect.addEventListener("change", () => {
  state.statusFilter = elements.statusSelect.value;
  if (state.liveApi) fetchLiveWorkloads(); else renderPodsAndLogs();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    elements.podSearchInput.focus();
    elements.podSearchInput.select();
  }
});

elements.refreshButton.addEventListener("click", async () => {
  elements.refreshButton.classList.add("loading");
  elements.refreshButton.disabled = true;
  if (state.liveApi) {
    await fetchLiveWorkloads();
    elements.refreshButton.classList.remove("loading");
    elements.refreshButton.disabled = false;
    showToast(state.queryError ? "实时查询失败" : "已从远端重新获取 Pod");
    return;
  }
  window.setTimeout(() => {
    elements.refreshButton.classList.remove("loading");
    elements.refreshButton.disabled = false;
    renderPodsAndLogs();
    showToast("工作负载列表已刷新");
  }, 620);
});

elements.copyCommandButton.addEventListener("click", async () => {
  const command = buildQueryCommand();
  try {
    await navigator.clipboard.writeText(command);
    showToast("查询命令已复制");
  } catch {
    showToast("当前浏览器不允许复制，请手动选择命令", "warning");
  }
});

elements.openLogViewerButton.addEventListener("click", () => {
  const pods = syncSelectedLogPods(getFilteredPods());
  if (!pods.length) {
    showToast("请先连接服务器并选择至少一个 Pod", "warning");
    return;
  }
  navigateToLogViewer(pods.slice(0, 2).map((pod) => pod.name));
});

function navigateToLogViewer(podNames) {
  const server = selectedServer();
  if (!state.liveApi || !server?.connected || !podNames.length) {
    showToast("请先连接服务器并选择至少一个 Pod", "warning");
    return;
  }
  const params = new URLSearchParams({
    server: server.id,
    runtime: state.runtime,
    space: state.space,
    q: state.podFilter.trim(),
    status: state.statusFilter,
  });
  podNames.slice(0, 2).forEach((podName) => params.append("pod", podName));
  window.location.assign(`/logs.html?${params}`);
}

document.querySelector("#themeButton").addEventListener("click", () => {
  document.body.classList.toggle("compact-density");
  showToast(document.body.classList.contains("compact-density") ? "已切换为紧凑密度" : "已切换为标准密度");
});

renderAll();
initializeLiveMode();
