# 03: 跨轮与审批恢复保留有效上下文

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02
Spec: ../spec.md

## What to build

在同一 Session 的下一轮、审批续跑和 worker 重建后继续执行并精确回读。

## Acceptance criteria

- [x] 恢复使用可解析引用与合法摘要边界，已执行工具不会重复。
- [x] 验证旧历史、Session Branch、不同 Session 拒绝以及过期和删除行为。

## Verification

使用持久事件和存储，从新的 runtime 实例恢复。

## Comments


Implementation owner: codex/harness-context-03, based on `88c0393`.

### Impact before implementation

| Path | Impact |
| --- | --- |
| Console, REST, SDK, Builder and Operator MCP | No public schema, event envelope, tool catalog, or product API changes. No Builder MCP tool change. The Default-only handoff is stored outside serialized event data. |
| Platform Agents and document extraction | Node Default inherits restoration. The active goal stays in the projection when approval supplies no new user message, and retains the existing attachment resolution path. |
| Package testing and publication | Node Default testing follows the same restoration path. Package publication and Agent or Session snapshot formats are unaffected. |
| Schedules, background runs, integrations and evaluations | Runs that use Node Default restore the same request context. Existing scheduling, action ownership, completion and evaluation contracts remain in place. |
| Delegation and local runtimes | The feature requires the Node factory budget and the SQL-backed runtime ports. In-memory delegation and external harnesses or local runtimes without those ports keep their current paths. |
| Historical data, approval and retention | Older rows have no checkpoint and keep their original history projection. Canonical approval results are replayed with their original calls. A branch copies authorized canonical rows and rebuilds references for its Session ID. Event retention removes the checkpoint with its anchor. Product Session access continues to use the existing tenant-scoped Session lookup. |

### Implementation and verification

- The provider cutoff remains an in-run index. To persist the handoff, resolve its endpoint to an unambiguous canonical event and validate the split against admitted history and complete tool pairs. The DB anchor and private JSON payload keep existing event types and public payloads intact. When a safe anchor cannot be resolved, the current run can still use its valid in-memory projection.
- Reference addresses are recorded from compacted previews independently of the summary model. Replay reports missing or expired source events explicitly. Branches omit source checkpoints and replace previews using result rows actually copied during branching. Direct calls with a source Session reference are rejected.
- Baseline `88c0393`: the fresh-runtime fixture rebuilt the original large request, estimated 7,463 tokens against a 7,000-token input allowance, and failed on an empty fresh summary. The candidate restores the earlier handoff, preserves the compacted legacy lookup's explicit reference even when the summary omits it, reads the exact range, writes `report.txt`, and performs zero new lookups or summary requests during the follow-up.
- `test/default-harness-large-result.test.ts` passes all 12 fixture cases. The 100-request run now rebuilds its runtime and restores the in-turn handoff on the first follow-up, with the same 99 canonical MCP results. The approval fixture uses the real approval-gated tool and canonical approval/result replay with an empty continuation message. It verifies the original goal, the complete tool pair, one canonical result and one output file. The branch fixture calls the real SQL event-prefix copy and input queue, proves inherited user input cannot run, verifies scoped exact readback, and asserts the canonical source-event expiry and whole event-log purge behavior.
- Focused main-node history, tool pairing, runtime, factory, execution runner, image and context suites passed with 69 tests. Main-node TypeScript passed. These checks used the installed workspace Vitest and TypeScript binaries. The new SQL column is added idempotently on startup by the existing event-log schema initialization. Production deployment, live provider verification, and production data migration were outside this work.
- On integration commit `7dbd76b`, the focused Node Vitest run passed all 12 cases and `pnpm --filter @open-managed-agents/main-node typecheck` passed.
