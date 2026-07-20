# LogHarbor 实时查询架构

## 需求

### 功能

- 在本地页面管理环境分组与 SSH 连接。
- 通过 SSH 实时执行 `kubectl get pod -n <namespace>`，支持任意关键词查询。
- 最多同时跟随两个 Pod 日志，初始返回最近 500 行。
- 日志在当前标签页的大屏中展示，支持左右/上下布局和字体缩放。
- 日志大屏按需监控当前 Pod 的 CPU、内存和 JVM GC，并显示短期趋势。
- 删除连接后关闭对应 SSH 会话与日志通道。

### 非功能

- 服务只监听 `127.0.0.1`，不直接暴露到局域网。
- SSH 凭据只保存在 Node 进程内存中，不写入磁盘或浏览器存储。
- 连接名称、地址、端口、用户名、认证方式、runtime 与 namespace 保存为本地 JSON，启动时恢复为未连接状态。
- Namespace、Pod 名、连接 ID 等进入远端命令前必须通过白名单校验。
- Pod 查询 15 秒超时，输出最大 2 MiB；SSH 保活并在断开后返回明确错误。
- 日志使用 SSE，浏览器关闭或切换 Pod 时立即关闭远端 channel。
- 监控仅在抽屉打开时每 5 秒采样，CPU / 内存与 GC 独立失败，且不占用日志流配额。

## 架构

```text
Main console (same origin, no log SSE)
  │ opens dedicated viewer with server/pod IDs
  ▼
Dedicated log viewer
  │ HTTP / SSE
  ├─ max-2 live log panes
  └─ on-demand metrics drawer (60 browser samples)
  ▼
Local Node gateway :4173
  ├─ static files
  ├─ in-memory SSH connection registry
  ├─ workload query parser/filter
  ├─ max-2 SSE log stream manager
  └─ fixed resource / GC metric command runner
       │ SSH2 exec channels
       ▼
Remote host → kubectl / docker
```

## 失败模式

| 失败 | 页面行为 | 缓解 |
|---|---|---|
| SSH 认证失败 | 显示连接错误，不进入已连接态 | 允许重新创建连接信息 |
| `kubectl` 不存在或无权限 | 显示远端 stderr | 不伪装成“0 个 Pod” |
| 查询超时 | 15 秒后终止 channel | 可手动刷新重试 |
| 日志连接断开 | 日志窗口显示流结束原因 | 切换 Pod 可重新建立 |
| 打开第三个日志 | 关闭最早日志 channel | 始终限制为两个 |
| Metrics Server 不可用 | CPU / 内存卡显示不可用原因 | GC 仍独立采样 |
| 容器无 `jstat` 或 Java 非 PID 1 | GC 卡显示不可用原因 | CPU / 内存仍正常显示 |

## 安全边界

这是面向单用户、本机运行的运维工具。若需要多人使用，必须在服务前增加 HTTPS、身份认证、RBAC、审计日志、集中式密钥管理和持久化主机指纹校验。
