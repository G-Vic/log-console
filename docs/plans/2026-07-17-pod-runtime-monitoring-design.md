# Pod CPU、内存与 GC 监控设计

## 目标

在日志大屏内为当前选择的一个或两个 Pod 提供轻量运行监控，不依赖新增 Prometheus、Loki 或数据库。监控只在面板打开时运行，每 5 秒采样一次，浏览器保存最近 60 个样本用于趋势展示。

## 数据来源

```text
日志大屏监控抽屉
        │ 每 5 秒，最多 2 个 Pod
        ▼
GET /api/servers/:id/metrics?runtime=k8s&space=dt&pod=...
        │
        ├── kubectl top pod -n <space> <pod> --no-headers
        │      └── CPU millicores、内存 bytes/MiB
        └── kubectl exec -n <space> <pod> -- jstat -gcutil 1
               └── Eden/Old/Metaspace 使用率、Young/Full GC 次数与耗时
```

Docker 模式分别使用 `docker stats --no-stream` 和 `docker exec <container> jstat -gcutil 1`。

## 交互

- 工具栏增加“Pod 监控”按钮，抽屉覆盖日志区底部，不离开当前页面。
- 每个已选择 Pod 显示 CPU、内存、GC 总耗时三个主指标，以及 CPU/内存最近 5 分钟趋势。
- GC 明细显示 Young GC、Full GC、Old 区和 Metaspace；刷新时间与 Pod 状态同时展示。
- 支持立即刷新和关闭。关闭后清除定时器，不再发起远端指标命令。
- Pod 增删、服务器或 Space 切换时，监控卡片与当前日志选择同步。

## 安全边界

- API 仅允许本机同源请求，并要求 SSH 连接已建立。
- 服务器 ID、Namespace、Pod 名继续使用已有白名单校验。
- 所有远端命令由固定模板构造；搜索词、日志内容等自由文本不会进入命令。
- `jstat` 固定采集 PID 1，不允许客户端传入 PID 或任意命令。
- 前端全部使用 `textContent`/DOM 节点渲染错误和指标，不使用 `innerHTML`。

## 性能与失败模式

- 一个刷新周期最多为两个 Pod 各执行两条短命令；同一轮未结束时跳过下一轮，避免堆积 SSH channel。
- CPU/内存和 GC 独立使用 `Promise.allSettled`，一类失败不会遮蔽另一类指标。
- `kubectl top` 失败时提示检查 metrics-server；`jstat` 失败时提示镜像工具和 PID 1 条件。
- 页面最多保存 60 个数值样本，不持久化监控数据。

## 验证

- 单元测试覆盖 CPU 单位、内存单位和 jstat 表格解析。
- SSH 集成测试覆盖 metrics API、部分失败降级以及不占用实时日志 channel。
- 浏览器验证无 Pod 空状态、单/双 Pod 卡片、立即刷新、关闭停止轮询和上下文切换。

