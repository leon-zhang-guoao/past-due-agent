# 01: Protect active Collect and Collect all

Category: bug
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Let an operator finish collecting Session outputs even when the current Sandbox reaches its idle deadline. Resume ordinary cleanup when collection is terminal.

## Acceptance criteria

- [x] Both the idle timer and background reconciler honor admitted collection for the same tenant, Session and Sandbox generation. Admission and idle destroy cannot both win for that generation.
- [x] Protection covers a queued or running single-file collection and the full Collect all request, including inventory, retries and gaps between files.
- [x] Success, failure, cancellation or timeout releases protection. Stale work cannot pin a Sandbox indefinitely, and a prior generation cannot protect a replacement.
- [x] Explicit teardown remains bounded and a request that loses the idle destroy race gets a clear unavailable outcome.

## Verification

Drive the existing Node HTTP/SDK and Worker collection path with controlled timing. Reproduce the idle race before the fix, then exercise both cleanup paths, terminal outcomes and restart recovery. Check neighboring Session teardown, lease fencing, authorization and automatic collection.


## Comments

The timer captures the released managed handle. The timer and reconciler share a durable
admission and destroy claim keyed to the tenant, Environment, Session and Sandbox
generation. After either idle path claims a generation, remote health treats that
handle as unavailable for the next turn. The retained managed lease lets the next
turn increment the generation. A failed queue write leaves a recoverable claim,
and the generation-specific operation ID deduplicates retries.

| Impact path | Decision |
| --- | --- |
| Console, REST and SDK | The existing Collect endpoint reports the idle race as its existing HTTP 409, now with the idle-cleanup reason. Collect all returns the existing failed report with `sandbox_unavailable`. No new SDK method or wire type. |
| Worker and background cleanup | The private work metadata adds an admission ID. Upload callbacks check that admission as well as the existing work lease and current Sandbox. Work queued by an older Node host is compatible and can defer idle cleanup for up to the previous 10-minute file limit for its generation. |
| Automatic collection and teardown | Turn-complete directory collection still runs before release, and automatic workspace transfers use the same gate. The external idle timer follows the reconciler's provider destroy path. Previously the timer reattached a fresh executor after release and retried the directory policy before destroy. Explicit destroy and Session deletion retain their existing bounded collection hooks. |
| Platform-owned Agents, documents, Package testing, scheduled work, integrations, evaluations and delegation | No changes to these producers or their configuration. Any resulting external Session that uses output collection or idle cleanup shares the same gate. Paperless still reads only completed artifacts. |
| Local runtimes and historical records | Local subprocess cleanup uses the managed local path. The gate is on the external monitoring record and defaults to empty for existing rows. Session snapshots, stored artifact expiry and existing retention policies are unaffected. |
| Builder MCP | No tool change. Collection and idle reclaim manage operator Session results and Worker lifecycle. |

### Evidence

- Before the fix, `test/session-artifact-worker-contract.test.ts` failed after inventory because the still-running directory request appeared eligible for idle destruction. The repaired contract uses the existing Node HTTP routes and typed SDK, a real SQL work repository with Worker heartbeats, and the real Worker transfer client against a local Sandbox executor. It covers queued and active work, inventory and file gaps, terminal results, tenant and operator authorization, stale Worker leases, a reopened SQLite database, an expired admission, failed destroy enqueue and restart recovery, and generation isolation. The single-file and directory idle-race outcomes are both asserted.
- At integration base `3b5565a`, the Node focused suites passed 55 tests with one existing skip. Command: `pnpm --filter @open-managed-agents/main-node exec vitest run --config vitest.config.ts --configLoader runner test/session-artifact-worker-contract.test.ts test/node-output-collections.test.ts test/sandbox-monitoring.test.ts test/sandbox-idle-reaper.test.ts test/sdk-session-contract.test.ts test/node-session-execution-runner.test.ts test/environment-work-route.test.ts`. The directory suite also verifies bounded teardown cancellation and interrupted report recovery. Main-node, execution-plane and sandbox-worker typechecks passed. The execution-plane suite passed 22 tests.
- The earlier broad command `pnpm --filter @open-managed-agents/main-node exec vitest run --config vitest.config.ts --configLoader runner` reported 755 passed, 14 skipped and 34 failed before the alignment to `3b5565a`. Examples included extra `session.status_idle` events in crash recovery, missing `vaults` in resource-access fixtures, and Node SQLite's truncation of the NUL-delimited active work key on read. The active-key failure reproduced on the unchanged integration base. The Paperless expiry failure from the broad run passed after alignment. Other broad failures were not individually baseline-checked.
- The full sandbox-worker suite reported 57 passed and one failed. Its worker config fixture omits the required `OMA_WORKER_NAME`. The same failure reproduced on the unchanged integration base. Live provider and PostgreSQL scenarios were not run. No deployment or external data migration occurred.
