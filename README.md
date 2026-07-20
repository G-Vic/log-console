# LogHarbor 日志控制台

一个在本机运行的实时 SSH / Kubernetes 日志控制台，覆盖：

- 默认根目录与新增目录
- 目录下新增 SSH 服务器连接信息
- 在环境分组中删除 SSH 连接信息（带二次确认）
- SSH 连接 / 断开交互
- Kubernetes 与 Docker 运行环境切换
- Space / Namespace 选择、Pod / 容器名称与状态筛选
- 通过 SSH 实时执行 `kubectl get pod -n dt --no-headers`
- 支持 `customer`、`admin` 等任意安全关键词；关键词在服务端内存中过滤
- 控制台点击 Pod 的“查看日志”后，当前标签页直接进入该 Pod 的日志大屏
- 日志大屏顶部可实时选择、切换或取消 Pod，最多同时查看 2 个
- 日志大屏顶部可切换已连接服务器与实时 Namespace / Space
- 每个日志窗口使用 `kubectl logs -f -n dt <pod> --tail 500`
- 上滚到顶部按 500 行加载更早日志，浏览器最多保留最近 5000 行
- 日志大屏支持关键词检索、命中高亮、0–50 行上/下文配置和大小写选项
- 检索配置点击“应用”后作用于所有已打开 Pod，清除后恢复完整 500 行
- 当前标签页日志大屏，支持左右/上下布局、双窗口拖拽调节与 13–22px 字体缩放
- 日志大屏内置可关闭的 Pod 监控抽屉，按需查看当前 1–2 个 Pod 的 CPU、内存与 JVM GC
- 监控打开时每 5 秒采样一次，浏览器保存最近 60 次 CPU / 内存数据并绘制约 5 分钟趋势
- GC 展示 Young / Full GC 次数与耗时，以及 Eden、Old、Metaspace、CCS 使用率
- 离开日志底部后暂停自动追尾，并通过“回到最新”恢复实时跟随
- 关闭单个日志面板会立即关闭对应 EventSource 与 SSH channel
- 日志复制、清空与返回控制台

## 运行

不能继续通过 `file://` 使用实时查询。请选择以下任一启动方式：

1. 双击 `start-live.cmd`。
2. 或在当前目录执行：

```powershell
npm start
```

启动后打开：

```text
http://127.0.0.1:4173
```

首次进入实时模式时，点击“新增服务器”，填写主机、SSH 用户名、密码或私钥文件绝对路径，然后点击“连接”。凭据只保存在 Node 进程内存中；服务重启后需要重新连接。

连接的名称、目录、主机、端口、用户名、认证方式、runtime 和 namespace 会保存到 `data/connections.json`。服务重启后服务器卡片会自动恢复，并显示“认证并连接”；密码和私钥正文不会写入该文件。

直接双击 `index.html` 仍可查看静态演示，但不会访问真实服务器，搜索 `admin` 也只会筛选演示数据。

## 实时后端

`server.mjs` 已实现：

- 静态页面与同源 JSON API。
- 基于 `ssh2` 的内存 SSH 连接管理。
- 非敏感连接元数据的本地持久化与启动恢复。
- 每次查询重新执行远端 `kubectl get pod`，不使用浏览器缓存数组。
- SSE 实时日志；每个 SSH 连接最多两个 channel。
- 历史日志使用短命令快照，不占用两个实时日志 channel 配额。
- Pod 监控使用短命令按需采样，不占用实时日志 channel 配额；关闭监控抽屉立即停止轮询。
- 15 秒命令超时、2 MiB 查询输出限制和 SSH 保活。
- Namespace、Pod 名、关键词和连接 ID 白名单校验。
- 本机地址、Origin 与跨站请求校验。
- CSP、`X-Frame-Options`、`nosniff` 等安全响应头。

当前接口：

```text
GET    /api/health
GET    /api/servers
POST   /api/servers/:id/connect
DELETE /api/servers/:id/connect
GET    /api/servers/:id/spaces?runtime=k8s
GET    /api/servers/:id/workloads?runtime=k8s&space=dt&q=customer&status=Running
DELETE /api/servers/:id
GET    /api/servers/:id/logs/history?runtime=k8s&space=dt&pod=pod-a&tail=1000
GET    /api/servers/:id/logs/stream?runtime=k8s&space=dt&pod=pod-a&tail=500
GET    /api/servers/:id/metrics?runtime=k8s&space=dt&pod=pod-a
```

### K8s 查询映射

页面中的参数对应关系为：

```text
Namespace: dt       -> kubectl get pod -n dt
查询关键词: customer -> 服务端过滤 Pod 名
显示命令: kubectl get pod -n dt | grep customer
实际命令: kubectl get pod -n dt --no-headers
```

实际返回按标准 `kubectl get pod` 字段解析：

```text
NAME                                                        READY  STATUS   RESTARTS  AGE
supcon-agentcustomer-deployment-688c5b8966-fw4qd            1/1    Running  0         63d
supcon-customerseniorvoice-deployment-6f94d99855-llv47      1/1    Running  0         34d
supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd        0/1    Running  0         56m
supcon-hgt-chat-customer-deployment-7cb97c7b97-qvg42        0/1    Running  0         56m
```

点击某个 Pod 的“查看日志”后，当前标签页直接进入日志大屏，后端启动对应日志流：

```bash
kubectl logs -f -n dt supcon-hgt-chat-customer-deployment-7cb97c7b97-jh9nd --tail 500
```

前端最多保持两个日志流；达到上限后，顶部 Pod 选择器会禁用其他未选择项。取消一个 Pod 会立即关闭其 EventSource 和 SSH channel，然后可以选择其他 Pod。

主控制台只负责查询 Pod，不启动 SSE；点击“查看日志”后才在当前标签页进入 `logs.html` 并建立该 Pod 的日志流。大屏默认也支持零日志流，顶部选择器会按原查询条件实时拉取 Pod，用户可在大屏中选择、切换或取消。关闭一个面板时，剩余面板自动铺满，同时服务端的日志 channel 从两个降为一个；返回控制台时全部终止。

日志检索只处理浏览器内已加载的日志（最多 5000 行），不会把关键词拼接到远端 Shell 命令。点击工具栏的检索按钮可配置关键词、上文行数、下文行数及是否区分大小写；点击“应用”后，现有日志和后续实时日志都会按同一配置更新，且配置会写入当前页面 URL。

打开日志后的首屏仍是最近 500 行。向上滚动到顶部时，页面通过不带 `-f` 的短命令扩大历史快照，每次增加 500 行，最多合并保留 5000 行；实时 SSE 不会因此重启。两个 Pod 的中间分隔条可拖动，双击恢复 50% 均分。切换服务器或 Space 会先关闭旧日志流，避免把不同环境的日志混在一起。

### Pod 运行监控

日志页工具栏中的“Pod 监控”只监控当前已选择查看日志的 Pod。抽屉默认关闭；打开后立即采样，并每 5 秒刷新。两个 Pod 会自动使用两列卡片，窄屏自动改为单列。点击“关闭”后停止后续采样，已有日志流不受影响。

Kubernetes 模式使用固定命令：

```bash
kubectl top pod -n dt pod-a --no-headers
kubectl exec -n dt pod-a -- jstat -gcutil 1
```

Docker 模式对应使用 `docker stats --no-stream` 与 `docker exec <container> jstat -gcutil 1`。CPU / 内存依赖 Kubernetes Metrics Server；GC 依赖容器镜像内包含 `jstat`，并假设 Java 主进程 PID 为 1。两类指标独立降级：例如没有 `jstat` 时仍可查看 CPU / 内存，页面会明确显示 GC 不可用原因。

所有监控命令均由后端固定模板生成。客户端只能提交经过白名单校验的 runtime、Namespace 和 Pod 名，不能传入 PID 或任意命令片段。指标只保存在当前浏览器内存中，不写入磁盘。

关键词不会进入远端 Shell 命令。Namespace 与 Pod 名进入固定命令前必须通过 Kubernetes 名称规则校验，从而降低命令注入风险。

## 验证

```powershell
npm run check
npm test
npm audit --omit=dev
```

详细架构与安全边界见 `docs/architecture.md`，Pod 监控决策见 `docs/adr/0003-on-demand-pod-runtime-metrics.md`。
