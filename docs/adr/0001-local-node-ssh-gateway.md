# ADR-0001：使用本地 Node SSH 网关

## Status

Accepted

## Context

静态页面无法安全地建立 SSH 连接，也不能实时执行 `kubectl`。需求规模是单用户本地工具，同时需要持续日志流和凭据隔离。

## Decision

使用一个绑定 `127.0.0.1` 的 Node 模块化单体：提供静态页面、JSON API、SSE 和基于 `ssh2` 的内存 SSH 连接池。Pod 查询先执行固定 `kubectl get pod` 命令，再在应用代码中过滤关键词；不把关键词拼接进 Shell 管道。

## Consequences

### Positive

- 一个进程即可启动，部署和调试简单。
- SSH 凭据不进入浏览器持久化存储。
- SSE 能复用 SSH 连接并在切换 Pod 时关闭旧 channel。
- 统一执行输入校验、超时、输出限制和错误处理。

### Negative

- Node 进程重启后连接与凭据丢失，需要重新连接。
- 单进程不适合多人共享或大规模并发。
- 首次连接采用进程内 TOFU 主机指纹策略，生产环境仍应配置固定指纹。

### Neutral

- 前端必须通过 `http://127.0.0.1:4173` 打开，不能继续使用 `file://` 才能进入实时模式。

## Alternatives Considered

- 浏览器直接 SSH：浏览器环境不支持且会暴露凭据，拒绝。
- 调用本机 `ssh.exe`：密码认证和流式 channel 管理较差，拒绝。
- 独立微服务：对单用户本地工具运营成本过高，拒绝。

## References

- https://github.com/mscdex/ssh2
