# CI 省量：draft PR 跳过（SEE-1736 §SPEC-030 推广）

`ci.yml` 与 `launch-ci.yml` 的所有 job 带 `if: github.event_name != 'pull_request' || !github.event.pull_request.draft`：

- **draft PR**：所有 job 跳过、不计费。
- **ready PR**：转 ready 时及之后每次推送（synchronize）正常执行。
- **push（main）/ 其它触发器**：条件恒真，行为不变。

`claude.yml`（Claude 对话通道，`issue_comment` / `pull_request_review_comment` / `claude` 事件）不是检查工作流，不适用 draft 跳过、保持原样。

验证（2026-12-17，SEE-1736 推广批）：YAML 解析通过；按 GitHub 表达式语义模拟 draft / 非 draft / 手动三种形态求值均符合预期；触发器面核对 `push` + `pull_request` 保留。
