# 02: Default 在长工具链中主动压缩并交付

Category: bug
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

在同一轮逐步检查真实输入预算，使用摘要和稳定边界继续完成任务。

## Acceptance criteria

- [x] 约 100 步 fixture 在同轮触发摘要，后续步骤持续使用摘要边界。
- [x] 预算包含工具、系统提示、输出预留和摘要请求。
- [x] 工具调用配对和产物准确；无法容纳的固定输入明确失败。

## Verification

Node Session 执行入口捕获请求，对比峰值、累计输入和准确交付。

## Comments

### Impact before implementation

| Path | Impact |
| --- | --- |
| Console, REST, SDK, Builder and Operator MCP | Node Default changes internal model requests. Existing tool, message, and Session contracts stay in place. No public API or MCP tool change. |
| Platform Agents and document extraction | Node Default applies the same budget to internal Sessions and file-bearing requests. The last user request and the latest tool group remain in the live request. |
| Package testing and publication | A Package test using Node Default receives the budget. Publication, snapshots, and Agent validation keep their existing contracts. |
| Schedules, background runs, integrations and evaluations | Runs with Node Default use the same request boundary. Existing tool execution, errors, artifacts, and terminal events remain the integration points. |
| Delegation and local runtimes | Node Default instances created through the factory apply the budget, including delegated Sessions built through that factory. External harnesses and Cloudflare are outside this change. |
| Historical data, approvals and retention | Existing durable history projection remains the source for first requests. The summary cutoff in this ticket lives in the current execution. Ticket 03 owns durable summary restoration. |

### Request budget and evidence

- Node Default uses the resolved provider model window estimate, with a 32,768-token fallback for unknown IDs. Agent metadata can supply a deployment total via `context_window_tokens`, a maximum input via `context_input_tokens`, and an output allowance via `context_output_tokens`. The effective wire estimate includes the prompt, tool and response schemas, attachment bytes and 256 tokens for request overhead. Token estimates are heuristic and the summary spans record the provider's reported usage.
- The SDK rebuilds the prompt from all step responses. Each provider request reuses the absolute cutoff into that prompt and retains the latest user request plus complete recent tool groups. Smaller isolated summary requests carry the existing handoff forward. When a summary fails, a still-valid previous request may proceed.
- Baseline `adf2871` completed the new fixture with zero summary requests. Candidate execution through the real Node harness factory, SQL event log, MCP tool and subprocess produced 100 main requests and 10 summaries, with estimated wire peak 7,797 tokens and cumulative 648,492 across both kinds of requests. The fixture used an 11,000-token input allowance and 1,000-token output reserve. It kept parallel calls paired, retained 99 original MCP results in SQL, and delivered the exact `report.txt`.
- Additional cases reject fixed input that exceeds budget due to system text, a tool schema or the output reserve before any provider call. They verify that an empty summary preserves the current projection only while it fits, and that initial history compacts through multiple bounded summary requests.
- The focused Node suite passed with 71 tests and one live Paperless test skipped. Main-node TypeScript passed. Live provider, routed deployment and cross-worker summary restoration were outside this ticket. No deployment or database migration occurred.
