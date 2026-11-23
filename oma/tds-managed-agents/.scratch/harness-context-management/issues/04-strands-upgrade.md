# 04: 验证 Strands 原生上下文管理和候选升级

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 03
Spec: ../spec.md

## What to build

比较 Strands 原接法、锁定版补接线和候选版补接线，用真实 Harness 证明卸载、摘要与回读。

## Acceptance criteria

- [x] 复用原生策略与可持久引用，避免历史只剩无法解析的内存引用。
- [x] 记录实际版本、模型窗口映射、兼容性、性能差异和回退方案。
- [x] 提交采纳或暂缓升级的证据；采纳则提供通过检查的候选改动。

## Verification

复用三类 Node 基准，覆盖新版工具事件、审批与回放。

## Comments

Implementation branch: `codex/harness-context-04`, based on `7be72ec`.

### Impact

| Path | Decision |
| --- | --- |
| Console, REST, SDK, Builder MCP and Operator MCP | Existing tool use and result event shapes and MCP result content are preserved. Node Strands can emit ordinary events for the model-only `read_tool_result` tool. Builder MCP tool decision is no tool change because there is no new configuration or publication operation. No REST or TypeScript SDK contract change. |
| Platform Agents, document extraction, Package publication and Package testing | The execution change applies when the Node factory selects Strands with a SQL-backed runtime. Existing calls and results keep their wire representations. Package publication, Agent versions and Session snapshots use their existing formats. |
| Schedules, background work, integrations, evaluation and delegation | The same Node Strands execution path applies when these callers select Strands. Visible results and approvals use the same event bridge. In-memory delegation and runtimes without the durable result log keep their existing wiring. |
| Historical Sessions, branches and retention | Sessions without a handoff replay canonical events. The handoff is anchored to an unambiguous tool result at a complete batch boundary. Branch replay uses copied rows with references rebuilt in the branch's scope. Expiry, deletion and reference authorization follow the existing Session log and range-reader checks. The stored checkpoint carries a summary and references, with original events retained. |

### Evidence and decision

- Retain the locked `@strands-agents/sdk` 1.8.0. OMA uses Strands' native conversation summarizer and its tool-pair boundary selection. Offload is an OMA request projection from the canonical Session log with a UTF-8 byte cap per preview and readback page. The 1.8.0 native offloader runs before the SDK emits `toolResultEvent`, which would put its replacement into OMA's audit stream. Its unrestricted read mode can also put the full body straight back into the provider request. [Strands 1.8.0 release](https://github.com/strands-agents/harness-sdk/releases/tag/typescript%2Fv1.8.0).
- Verified the published candidate with `npm view @strands-agents/sdk@1.24.0 version engines dist.tarball` and `npm pack @strands-agents/sdk@1.24.0`. The package requires Node 22 or newer. The isolated Node 24.14.0 compatibility pass resolved the published candidate and its peers independently of the workspace lock. The same new OMA wiring worked on both versions. The candidate's experimental ContextManager adds a native stash and retrieval tool. The stock `auto` mode would create an in-memory stash unless the caller provides storage, and the new stash requires a separate key, read, write, list and deletion contract. Its text limit counts JavaScript characters, and the unrestricted media path returns a native block. The tested readback therefore uses the existing OMA Session range reader on both versions. [Strands 1.24.0 release](https://github.com/strands-agents/harness-sdk/releases/tag/typescript%2Fv1.24.0).
- Native compression compares Strands' projected input to OMA's effective input allowance. Agent metadata supplies `context_window_tokens`, `context_input_tokens`, `context_output_tokens` and the optional `compaction_trigger_fraction`. Known Claude and MiniMax model identifiers reuse the existing estimate. Unknown deployment identifiers fall back to a 32,768-token total window if the Agent metadata omits the capacity. The heuristic includes provider messages, tool schemas, system text and request overhead. The adapter sets the provider output allowance and guards both main and summary requests before dispatch. Available provider usage drives subsequent SDK estimates. If usage is absent, the SDK receives a heuristic estimate and OMA accounting continues using reported usage.
- The original 1.8.0 connection sent all 2,000 rows again after the MCP tool. Both wired versions replace the result with a bounded preview, retain the original Strands MCP wire value in SQL and streaming, and complete an exact range read and report write with a fresh harness and runtime. The 100-step fixture makes 98 MCP lookups and a sandbox write. It verifies the native summary, removal of old tool bodies, complete retained tool results, exact artifact and fresh-runtime handoff. A separate fixture exercises real Strands HITL and a real confirmed write, then replays the canonical tool call/result from SQL before the resumed provider request. The fixture stages the ordinary Node approval events around the actual gated write.
- Before wiring checkpoint persistence, fresh replay of the long chain tried about 75,607 input tokens against the configured 12,000-token allowance. Native reduction now checkpoints complete event-backed boundaries through the existing private storage port. When a reduction cannot be mapped to a safe boundary, its in-turn summary remains available and the existing checkpoint and canonical log remain intact.
- The original long-chain counterfactual admitted oversized input at the test provider so all 100 calls could be measured. With no native summary, it peaked at 73,807 estimated input tokens and used 3,811,156 cumulative. The wired 1.8.0 and 1.24.0 runs each made 100 main requests and 30 summary requests. Both peaked at 8,672 estimated input tokens and used 833,083 cumulative, including summaries. Estimates use UTF-8 bytes divided by four for the serialized provider call. These are deterministic fixture estimates.
- The candidate lock resolution on `7be72ec` produced a 1,574-line diff touching unrelated workspace package resolution, and selecting 1.24.0 yielded no improvement in these checks. Keep the existing package manifest and lock resolution. For rollback, revert this ticket's code while retaining the original Session event log. Existing releases disregard the private handoff; an authorized reader can still recover original result events. No production deployment or data migration took place.

### Commands

- Locked SDK, Node 24.14.0. Direct installed Vitest ran 46 focused tests across `strands-context`, `default-harness-large-result`, `node-harness-factory`, `read-image-harness`, `tool-history-pairing` and `node-session-execution-runner`. Main-node TypeScript passed.
- Candidate SDK, Node 24.14.0. The corresponding isolated run passed 34 tests in the same set with the Default suite omitted, plus main-node TypeScript. This verifies the published package against the adapter. A complete workspace install with the candidate lockfile, a live provider, and the stock candidate stash were not used as verification.
