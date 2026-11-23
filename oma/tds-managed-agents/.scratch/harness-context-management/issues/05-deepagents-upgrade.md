# 05: 验证 DeepAgents JS 原生上下文管理和候选升级

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 03
Spec: ../spec.md

## What to build

比较 DeepAgents 原接法、锁定版补接线和候选版补接线，验证文件 backend 与模型窗口。

## Acceptance criteria

- [x] 原生摘要在同轮生效，卸载路径可写，回读有界且跨轮有效。
- [x] 验证长单行回读、原始结果与产物路径，记录 peer 依赖和回退方案。
- [x] 提交采纳或暂缓升级的证据；采纳则提供通过检查的候选改动。

## Verification

复用三类 Node 基准与工作区、产物测试。

## Comments


2026-11-17，基于 `7be72ec`。**暂缓升级，也暂缓把接线实验合入。** 锁定版补接线通过本地 Node 基准。候选版第二轮的摘要请求超出模型窗口。生产接线保留当前行为，因此第一项集成验收保持未关闭。

### 对比与复现

- 锁定版的真实依赖为 DeepAgents 1.10.8、LangChain 1.5.3、Core 1.2.3、LangGraph 1.4.8、Checkpoint 1.1.3、Graph SDK 1.9.26、LangSmith 0.8.3。候选为 [DeepAgents JS 1.16.5 官方发布](https://github.com/langchain-ai/deepagentsjs/releases/tag/deepagents%401.16.5)。
- `npm view deepagents@1.16.5 peerDependencies --json` 返回 LangChain ^1.6.4、Core ^1.3.7、LangGraph ^1.6.1、Checkpoint ^1.1.5、Graph SDK ^1.9.23、LangSmith >=0.11.0 <1.0.0，以及可选的 Anthropic ^1.5.13 和 OpenAI ^1.6.3。隔离的 strict-peer 安装实际解析为 1.16.5、1.6.6、1.4.1、1.7.5、1.2.3、1.17.0、0.12.0（顺序同锁定版）。候选验证使用该独立依赖副本，生产 workspace 的 pnpm lockfile 没有改动。
- 实验分支 `codex/harness-context-05-experiment`，提交 `7754a87377b0fc70af8af35d6f166b9b27c8d98e`。补接线向原生摘要传递 OMA 共享模型输入预算，并将 SDK 生成的虚拟路径映射到 Session workspace。实验中的读回将长行映射为可寻址的有界页。canonical SQL event log 保存原始工具结果。基线从 `7be72ec` 运行同一个实验测试文件，使用原始生产接线。
- Node 24.14.0，真实 Node harness factory、SQLite event log、LocalSubprocessSandbox、MCP 工具构造，以及确定性 MCP 和模型提供方 fixture。100 步运行真实 `printf` 子进程。第二轮创建新的 Node runtime 和 DeepAgents 图，读取同一个 Session workspace。统计输入为模型实际收到的 prompt 和工具定义的 JSON UTF-8 字节数除以四并向上取整，含摘要调用。该数字是估算。

```sh
OMA_DEEPAGENTS_METRICS_FILE=/tmp/deepagents-sizes.jsonl \
  node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts \
  deepagents-context.test.ts deepagents-artifact-tool.test.ts node-harness-factory.test.ts \
  tool-history-pairing.test.ts read-image-harness.test.ts
node node_modules/typescript/bin/tsc --noEmit -p apps/main-node/tsconfig.json
```

表中每格为输入峰值 / 累计输入 / 模型调用（其中摘要调用）/ 工具调用。

| 场景 | 1.10.8 原接线 | 1.10.8 补接线 | 1.16.5 补接线 |
|---|---|---|---|
| 2,000 行首轮，24,000 上限 | 4,625 / 13,231 / 3 (0) / 2，缺少精确值，产物未生成 | 4,999 / 18,483 / 4 (0) / 3，报告文件精确 | 3,204 / 11,295 / 4 (0) / 3，报告文件精确 |
| 同 Session 2,000 行第二轮 | 首轮失败 | 5,739 / 10,463 / 3 (1) / 1，精确读回 | 46,367 / 53,124 / 3 (1) / 1，摘要超限 |
| Unicode 宽单行首轮，24,000 上限 | 5,105 / 14,191 / 3 (0) / 2，缺少精确值，产物未生成 | 5,558 / 20,080 / 4 (0) / 3，报告文件精确 | 3,762 / 12,891 / 4 (0) / 3，报告文件精确 |
| 同 Session 宽单行第二轮 | 首轮失败 | 5,887 / 10,690 / 3 (1) / 1，精确读回 | 65,165 / 72,147 / 3 (1) / 1，摘要超限 |
| 100 步，16,000 上限 | 71,367 / 3,809,353 / 101 (0) / 100，未摘要且超限 | 8,810 / 807,908 / 120 (19) / 100，摘要生效并交付 | 13,741 / 933,234 / 107 (6) / 100，摘要生效并交付 |

基线 20 通过、3 失败。锁定版补接线 23 通过。候选补接线 21 通过、2 失败，两次失败发生在 replay 摘要窗口断言。脚本提供方允许记录超限调用，未模拟供应商接受请求。锁定版补接线和候选独立依赖的 main-node TypeScript 检查均通过。已验证两个补接线版本首轮产物内容与原始工具结果文件的完整性，锁定版还通过重开图后的 canonical 原始 SQL MCP 事件断言。原接线已卸载大 MCP 响应，但 JSON 序列化后成一条长行，按行定位不到远端记录。两次候选 replay 超限均来自摘要请求。检查 npm 发布包发现 1.10.8 为原生摘要设置了默认裁剪上限，1.16.5 仅在显式传入 `trimTokensToSummarize` 时裁剪，`createDeepAgent` 默认创建的摘要中间件未设置此项。

### 影响与回退

| 路径 | 结论 |
|---|---|
| Console/API、公共 SDK、Builder MCP | 证据提交不改变事件或 REST 合约，无 Builder 工具变更。实验对比检查了原始 MCP 结果和历史工具组配对。 |
| 平台 Agent、文档提取、Package 发布/测试、调度与后台、集成、评估 | 生产代码不变。使用 DeepAgents 的任何 Session 都可能触发实验接线，超出本地 MCP/Node fixture 的运行方需单独验证。 |
| 委派、审批与历史 Session | 实验继续使用 OMA 事件回放，未持久化 LangGraph checkpoint。在历史原文较大时，新图会重新摘要。原生委派、审批续跑、并行结果与旧引用没有针对实验改动验证。 |
| 本地和托管运行、保留和删除 | 测试覆盖本地 Session workspace 的写入和后续读取。托管 worker 替换后的快照恢复、分支隔离、保留与删除，以及不可写 backend 的行为还需验证。实验按原生文件名映射，重复工具调用 ID 和会话历史文件追加也需验证。 |

恢复计划是在候选上重新验证有界的原生摘要输入和旧日志投影，完成 offload 生命周期与访问验证，再计划兼容的 peer 更新和 pnpm 冻结安装。当前返回原接线和锁定版即可复现基线。证据提交无需数据迁移，无生产部署。未来单独采用候选时，回退 Agent 依赖、lockfile 和接线提交，保留 OMA SQL 事件；确认新版本 offload 引用仍可读取后再放行回退场景。


### 锁定版接线的持久化缺口

验证分支 `codex/harness-context-05-constraints`，提交 `8936293f9574c501a38a920a71347548d47d7c33`。锁定版接线实验的两项 Node 验收探针预期应通过，实际均失败。

```sh
node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts \
  deepagents-context.test.ts -t 'requires durable|share a native filename'
```

1. SQLite trigger 拒绝写入 `agent.mcp_tool_result`。在 runtime flush 报告写入失败前，模型已经收到第二次请求，预期仅有第一次请求。Node event bridge 与 SDK 模型循环独立推进，单独在模型适配器读 SQL 日志无可靠的结果就绪屏障。
2. `one.two` 与 `one_two` 是独立调用。SDK 将二者映射至同一个原生文件名；第一条引用读回第二个工具的内容。按原生文件名直接映射到 Session workspace 无法提供稳定的原始结果引用。

下一步先在工具执行出口建立持久化屏障，捕获完整 ToolMessage 或 Command 中的工具结果，按原调用写入 canonical event log 并等存储成功，再向 SDK 提供引用。需与现有 event bridge 协商调用/结果的发布归属，保留审批者提交的外部结果，避免重复事件和工具执行。复用以 Session 与 SQL 序号为键的有界结果分页，先投影历史大结果，再运行原生摘要。摘要的写入路径应按 Session 分配并验证重启、分支、过期和删除，应能追加多次摘要。用真实 Node 入口复测 SQL 失败、并行工具、两个冲突文件名、审批续跑和换 worker 后首次请求预算，再决定是否发布锁定版接线。

- 集成提交 `d3e3a7f` 通过该工单的目标验收。最终结果、基线失败对比和未运行的环境检查见 [evidence.md](../evidence.md)。
