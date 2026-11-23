# 01: Default 在大工具结果后继续执行

Category: bug
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

从真实 Node Agent Session 执行入口，将大工具结果保存、预览、分页回读并完成交付。

## Acceptance criteria

- [ ] 模拟 2,000 行和超长单行，下一步没有全量原文，指定范围可精确读回。
- [ ] 保存失败不产生可读假引用，回读限制能防止再次撑大请求。
- [ ] 原始结果和工具事件兼容既有客户端。

## Verification

真实 Default 与 MCP 工具路径，固定模型请求与最终产物断言。

## Comments

### Impact before implementation

| Path | Impact |
| --- | --- |
| Console, REST, SDK, Builder and Operator MCP | Canonical MCP and built-in tool events still carry original results and retain their schemas. Projection and pagination are internal to provider requests, with no public API or MCP tool change. |
| Platform-owned Agents and document extraction | Default Node Sessions share the request projection. Text-only oversized results qualify. Native image and document results retain their existing model path. |
| Package publication and testing | Publication and configuration schemas are untouched. Package tests that use Node Default inherit projection without changing accepted Agent configuration. |
| Schedules, background runs, integrations and evaluations | Runs that use Node Default inherit the same behavior, with existing event and terminal-state contracts. MCP discovery and outbound calls retain their current wiring. |
| Delegation and local runtimes | Parent Default Sessions can page their own oversized results. In-memory delegated runtimes and separate local external harnesses do not opt into the Node canonical store. |
| Historical data, approval and retention | Read-only projection uses already durable tool events, including old events and approval replay. A reference is scoped to its Session, including after branching. References resolve through the Session log, inheriting its deletion/retention with no additional storage or migration. |

### Verification evidence

- Baseline `690b60e` failed both provider assertions in `test/default-harness-large-result.test.ts`. The second request carried the fixture's hidden audited value for both the 2,000-row result and the wide single line.
- Ticket branch passed both fixtures through `buildNodeHarness`, `NodeHarnessRuntime`, the actual MCP SDK tool built by `buildTools`, the SQL event log, and the local subprocess sandbox. Each run made four model requests, recovered the exact value, wrote `report.txt`, emitted the final message, and preserved the original complete MCP event in the event log and the live stream hub.
- A SQLite INSERT trigger rejected the canonical tool result. The harness surfaced the persistence failure after one provider request, with no successful result or model-visible reference. An eight-read batch of wide Unicode verified exact slices, a 2,048-byte page payload limit, an 8,192-byte aggregate included-page budget, and rejection of a foreign-Session reference.
- Main-node TypeScript check passed. The focused Node run covered large results, history, runtime, factory, execution runner, image and delegation tests, with 56 passing and one live Paperless test skipped. Production deployment, database migration, and live provider verification were out of scope.
- The provider test uses a local JSON-RPC fixture and captures actual SDK model calls. It uses Node harness execution and storage components directly. Full routed server, worker and provider checks remain for integrated acceptance.
