# ADR-0003：使用 kubectl top 与 jstat 按需采集 Pod 运行指标

## 状态

Accepted

## 背景

日志大屏需要同时观察 CPU、内存和 Java GC，但当前工具只有 SSH/Kubernetes 连接，没有 Prometheus 地址、Actuator 端口映射或指标数据库。

## 决策

监控抽屉打开时，每 5 秒通过本地后端和已有 SSH 连接执行固定的 `kubectl top pod` 与 `kubectl exec ... jstat -gcutil 1`。浏览器仅保留 60 个短期样本。CPU/内存与 GC 独立失败、独立展示。

## 结果

### 正面

- 无需部署新组件即可立即观察核心指标。
- 使用现有 SSH 权限和安全校验，不开放集群 API 凭据给浏览器。
- 面板关闭后零采样开销。

### 负面

- CPU/内存依赖 Kubernetes metrics-server。
- GC 依赖容器包含 jstat，且 Java 进程为 PID 1。
- 仅保存浏览器会话内短期趋势，不适合告警和长期分析。

### 中性

- 后续如接入 Prometheus，可保持前端指标模型不变，仅替换后端数据源。

## 备选方案

- Prometheus：能力最完整，但缺少现成地址、认证和指标标签约定。
- Spring Boot Actuator：GC 指标丰富，但不同服务端口和访问策略不统一。
- JMX 远程连接：配置与安全成本高，不适合当前本机轻量工具。
