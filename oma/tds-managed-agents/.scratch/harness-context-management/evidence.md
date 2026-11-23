# 集成验收

运行时代码提交 `d3e3a7f`。比较基线 `b78e42a`。交付范围为 on-premise Node。

## 模型请求与任务结果

下表按测试捕获的模型请求估算输入 token，格式为峰值 / 累计。包含测试内摘要调用时已计入累计。不同 harness 的固定提示与 fixture 有差异，数值用于验证各自预算和行为。

| Harness | 2,000 行首次查询 | 约 100 步同轮任务 | 同 Session 跨轮精确回读 |
| --- | --- | --- | --- |
| Default | 2,441 / 8,944 | 7,797 / 648,492，100 次普通调用、10 次摘要 | 3,229 / 9,359，恢复摘要后精确写入产物 |
| Strands 1.8.0 | 2,275 / 4,248 | 8,672 / 833,083，100 次普通调用、30 次原生摘要 | 2,506 / 7,201，由新 Agent 读回并写入产物 |
| DeepAgents JS 1.10.8 | 4,736 / 18,087 | 8,964 / 823,462，120 次请求，其中 19 次原生摘要 | 5,379 / 10,140，更换工作区后读回精确值 |

DeepAgents 宽单行第一轮 4,733 / 18,078，换工作区回读 5,369 / 10,127。长工具链完成后更换工作区续跑 6,386 / 16,567。所有首轮/续跑验收都以输出值或文件内容核对正确性。Default 宽单行 2,438 / 8,934。测量来自锁定依赖，两个升级候选此前在独立依赖环境的结果保留在 04、05 工单。

## 功能和审查证据

- DeepAgents 在向 SDK 返回预览前等待 Node SQL 提交完整工具结果。SQLite 拒绝插入时，provider 只收到第一次请求。易碰撞的原生文件名换成 Session 序号引用；并行调用结果、子 Agent 线程、同名的前次审批与本次真实暂停均有针对性验证。内部回读在 blanket always_ask 配置下仍正常工作。普通读取遵循原权限。
- DeepAgents 原生 summary archive 是绑定工作区的辅助文件。它可能随沙箱回收消失。模型可恢复的数据依赖 SQL 引用，替换工作区后的大结果回读及长链续跑均已验证。审批测试经过真实 native HITL 暂停，以 Node 采用的 canonical 工具输入执行批准，再重建 runtime；不是单独的真实 HTTP 审批测试。
- Standards 与 Spec 双轴审查修复了内部读回工具事件的误分类、输出上限、审批匹配与路径映射，以及 PostgreSQL checkpoint 列并发添加。SQLite 迁移路径在 Node fixture 中工作；真实 PostgreSQL 多副本启动没有运行。
- 全量 main-node Vitest 结果：基线 865 通过、24 失败、15 跳过；候选 873 通过、24 失败、15 跳过。两次失败用例名称集合完全相同。main-node TypeScript 和整个变更的 diff 空白检查通过。未连接生产 MCP 或模型供应商，也未部署或执行生产数据迁移。
- 事件和 REST、SDK、Builder MCP 的公开 schema 无变动。Node Default、Strands 和 DeepAgents 的现有调用方沿用其持久事件和工具审批。平台 Agent、文档提取、Package 验证、调度、后台与评估经同一 Node 执行路径时继承变更。针对性 fixture 覆盖原生委派、历史重建及审批，独立线上运行样本仍待部署验证。旧 Session 保持兼容可选 checkpoint；可回读原文随 Session 事件保留和删除。回退候选代码会停止读写新 checkpoint，原始事件仍可重建。

## Follow-up: shared model capabilities and empty `length` recovery

Candidate source is `codex/context-output-budget-recovery` at the current
working tree. The shared registry recognizes GPT-6 aliases at context
1,050,000 / input 922,000 / output 128,000. All three Node harnesses resolve
the same capability profile. Their Agent `context_*_tokens` settings can lower
deployment limits. Default starts GPT-6 requests at 32,000 output tokens and,
for an empty `finish_reason=length` response, retries once at 128,000 while
keeping the request within the configured context/input ceilings. The retry
path has no tool calls or visible text to replay. A fixture also verifies an
explicit 4,096 output ceiling is not raised.

- Individual integration commands: Default `test/default-harness-large-result.test.ts` — 25 passed; DeepAgents `test/deepagents-context.test.ts` — 9 passed; Strands `test/strands-context.test.ts` — 4 passed. Each was run with the direct Vitest binary from `apps/main-node`.
- `pnpm --filter @open-managed-agents/main-node typecheck` — completed without diagnostics.
- `git diff --check` — passed.
- Live gateway/deployment limits and deployed behavior remain unverified. Agent metadata is required when the corporate gateway exposes lower limits than Azure's published GPT-6 model profile.
- Additional unknown-alias cases with no explicit budget and no durable projection passed for both external harnesses. A later multi-file Vitest invocation exited with SIGSEGV (139) without reporting test results; the component files passed individually with exit code 0. No production provider was contacted.
