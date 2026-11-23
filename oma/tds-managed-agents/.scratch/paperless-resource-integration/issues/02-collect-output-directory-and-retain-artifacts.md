# 02: Collect Session outputs through lifecycle and retention

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01-collect-one-binary-session-output
Spec: ../spec.md

## What to build

A Session operator can rely on OMA to collect eligible files from the declared output area at normal completion and before ordinary sandbox teardown. The operator can see complete, partial and failed collections, retry recoverable failures, and understand when short-lived OMA staging will expire.

## Acceptance criteria

- [x] Files from the declared output area are discovered and collected at the agreed lifecycle points; unrelated sandbox paths are not exported. Collection handles multiple files without silently dropping files beyond count or total-byte limits.
- [x] Console and SDK expose per-file and overall collection state, limits, observed time, retry outcome and whether a sandbox is unavailable. Partial files are not downloadable as complete artifacts.
- [x] Ordinary teardown attempts bounded collection before destruction. Forced termination does not wait indefinitely and reports which outputs could not be collected.
- [x] Repeated collection is idempotent; a same-name changed file becomes a distinct revision. A missing source file does not delete an existing collected artifact or any externally published document.
- [x] Configurable short-term retention expires staging and incomplete transfers without deleting published Paperless documents or unrelated Session resources. Session deletion and recovery/resume behavior are explicit.
- [x] Tests cover real external worker collection, retry, interrupted transfer, partial results, lost sandbox, teardown, historical Sessions and neighboring Memory synchronization. Any REST addition has matching typed SDK support and a Builder MCP impact decision.

## Verification

Drive a real external worker through the Node Session lifecycle using the public SDK and observe Console outputs before and after teardown. Compare downloaded hashes, exercise failure/retention scenarios and record any UAT checks not yet run. Mocks may replace external dependencies in deterministic tests but may not bypass collection authorization or service validation.

## Comments


### Implementation and impact — 2026-11-03

Candidate: `codex/paperless-lifecycle-02`, based on integrated `ce1eef7` (includes publication 06). The inherited uncommitted implementation was preserved, inspected and completed. Collection uses the existing lease-fenced binary transfer; inventory alone is a bounded JSON metadata result. Declared output roots, no-follow snapshots and complete-only artifact publication remain the authority boundary.

| Path | Impact and compatibility |
| --- | --- |
| Console / Node REST / SDK | Add directory scan/retry and persisted overall/per-file state; existing single-file and filename APIs remain. Complete artifacts expose expiry. Publication controls from ticket 06 are preserved. |
| Platform-owned Agents / document extraction | No new Session-create or snapshot validation; existing File materialization stays intact. Their external turns use the same collection hook, and absent output roots are empty collections. |
| Package tests / schedules / background execution | External Session turns collect before release; idle destruction and explicit Session deletion collect before destroy. No new Agent configuration field or package format. |
| Memory synchronization | Remote executor still synchronizes Memory before its pre-destroy collection hook. The provider and idle-reaper regression tests and Session Memory route tests pass. Missing outputs never invoke Memory deletion or artifact deletion. |
| Integrations / Paperless | Collection and physical expiry touch only Session `.artifacts`; no Paperless deletion endpoint is called. Publication records/pointers stay in the publication store. |
| Evaluations / delegation | Shared external Session lifecycle applies; no new callable Agent tool, principal inheritance or evaluation verdict. Evaluation deletion shares the bounded teardown hook. |
| Local runtimes / historical snapshots | Existing local output list/download remains; directory collection explicitly reports unsupported. Missing collection reports return null; no snapshot/data migration. Persisted running reports without an active host collection become failed/partial with an interruption/retry explanation. |

REST/SDK mapping: `POST /sessions/:id/outputs/collect-directory` ↔ `sessions.outputs.collectDirectory(id)` returns `SessionOutputCollection`; `GET /outputs.collection` ↔ typed `outputs.list(id).collection`. Same Session read/use authorization and tenant scoping as existing collect/download routes; no environment returns 409, missing Session 404, denied Session 403. Worker/transfer failures return a structured failed/partial report with retry attempt and sandbox-unavailable state. **Builder MCP decision: no tool change**: runtime Session output collection is outside Builder's Agent-configuration tasks. The SDK changeset and usage example are included.

Budgets: configurable `OMA_SESSION_OUTPUT_MAX_FILES` (100), `OMA_SESSION_OUTPUT_MAX_TOTAL_BYTES` (256 MiB), existing `OMA_SESSION_ARTIFACT_MAX_BYTES` (32 MiB), `OMA_SESSION_OUTPUT_COLLECTION_TIMEOUT_MS` (120 s), `OMA_SESSION_OUTPUT_RETRIES` (1), `OMA_SESSION_ARTIFACT_TTL_MS` (24 h), and `OMA_SESSION_ARTIFACT_SWEEP_INTERVAL_MS` (60 s). Teardown caps collection at 10 s, including stalled workers; exceeding limits marks files skipped/failed instead of silently omitting them. Inventory itself rejects more than 10,000 entries. TTL expiry hides complete artifacts immediately; periodic sweep removes complete bytes and abandoned stages. Session DELETE removes its output directory. Same-content recollection preserves its real expiry metadata; changed bytes produce a revision; missing sources do not remove previous artifacts.

### Verification evidence — 2026-11-03

Commands below use the installed `node_modules` binaries directly because pnpm's automatic dependency check refuses the temporary shared dependency symlink. That symlink is excluded from the commit.

- Red → green: `node .../vitest.mjs run --config apps/main-node/vitest.config.ts node-output-collections.test.ts` first failed because a saved running collection remained running. Added interruption recovery and a deadline for nonresponsive worker promises; the same regression passes. It also verifies retry/partial reports, limits, lost-sandbox state, physical complete/incomplete TTL cleanup and preservation of unrelated legacy output bytes.
- Actual external runtime: `OPENSANDBOX_TEST_API_KEY_FILE=/private/tmp/oma-opensandbox-it/api_key node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts session-artifact-worker-contract.test.ts` passed 1/1 in 19 s. Typed SDK calls real Node Hono Session routes and production SessionService validation, actual OpenSandboxSessionRunner and authenticated worker artifact HTTP routes, official local OpenSandbox server `127.0.0.1:18080`, and isolated `python:3.12-slim` sandbox. Independent bytes `00 ff 2a 0a` download with SHA-256 `f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e`; retry preserves ID, changed bytes produce a new ID; directory inventory yields explicit partial/symlink/oversize rows. Denied principal, wrong tenant, stale worker lease and path escape remain rejected. The fixture runs worker lifecycle bookkeeping in-process and uses in-memory repositories; this is not a claim of a fully booted main-node/worker-process lifecycle test.
- Docker external filesystem variant: `OMA_TEST_DOCKER_OUTPUTS=1 ... session-artifact-worker-contract.test.ts` passed 1/1 before the final publication merge; subsequent plain-local Node/worker contract passes on the merged candidate.
- Focused integrated Node checks: collection, external-worker contract, remote provider destruction, SDK Session contracts, sandbox idle reaper, Session Memory routes and resource-access boundaries. Final run: 7 files, 171 passed and 1 intentionally skipped live-publication fixture. Console `Panels.test.tsx` passes 3/3, covering one-file collection, directory partial/retry and integrated publication controls.
- Worker collection tests pass 4/4. Full sandbox-worker suite: 56 pass, 1 fail in unchanged `config.test.ts` fixture lacking required `OMA_WORKER_NAME`; not counted as a suite pass.
- Main-node, sandbox-worker, Console and SDK source typechecks, SDK consumer typecheck, SDK build, generated wire-type freshness and 11 built-SDK tests pass. `git diff --check` passes.
- Wider Node suite was interrupted: its known `environment-work-repo.test.ts` active-key/NUL truncation failure was independently reproduced (20 pass, 1 fail); other old fixture failures occurred, and the concurrent integration merge briefly introduced conflict markers into child-process startup. Those transient crash-recovery failures are invalid acceptance evidence. Full Node suite is **not** claimed green; focused checks were rerun after conflicts were resolved.

Remaining integrated UAT gaps: live browser Console interaction with the new directory button; fully booted main-node + separate worker process automatic turn-complete/forced-delete collection; real process kill during a directory transfer and restart; live post-publication Paperless retention observation. Deterministic public-interface tests cover the corresponding state/TTL/deadline behavior but do not substitute for those production-process observations. No production deployment, package publication, external Paperless deletion or data migration occurred.


### Integration verification — 2026-11-03

Merged implementation `494dd2f` and merger correction `2e4ab0a` into integration
candidate `9d4e80e`, preserving ticket 06 publication routes, controls and SDK
contracts. No merge conflicts occurred. Execution remains **in-progress** pending
the outstanding full-process/browser/restart/live-retention acceptance below.

The merger reproduced an additional teardown failure: joining an active manual
collection waited on its 120-second budget instead of the 10-second teardown
budget. The public coordinator regression failed before correction, then passed
with an active-scan abort deadline. Cancellation reaches host work polling and
requests worker-work cancellation; a late inventory result does not replace the
terminal failed report. Existing completed files remain available in a partial
report, and the worker lease-fenced binary transport remains unchanged.

Checks run from the integration checkout using its installed dependencies:

- `node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts node-output-collections.test.ts session-artifact-worker-contract.test.ts remote-sandbox-provider.test.ts sdk-session-contract.test.ts sandbox-idle-reaper.test.ts resource-access-boundary.test.ts`: 6 files, **169 passed, 1 intentionally skipped** live-Paperless fixture. Includes the new active-teardown/late-result regression, partial/retry/TTL behavior, existing publication/authorization SDK contracts and Memory-before-destroy ordering.
- `OPENSANDBOX_TEST_API_KEY_FILE=/private/tmp/oma-opensandbox-it/api_key node node_modules/vitest/vitest.mjs run --config apps/main-node/vitest.config.ts session-artifact-worker-contract.test.ts session-memory-stores-route.test.ts`: 2 files, **4 passed**, 19.20 seconds. Actual local OpenSandbox server and isolated sandbox, typed SDK through real Node routes and production SessionService validation, authenticated worker artifact transfer, directory partial results, binary checksum/revisions and neighboring Memory resource routes. As above, fixture lifecycle bookkeeping is in-process; this does not establish a separately booted worker lifecycle.
- Console `Panels.test.tsx`: **3 passed**, including directory retry and preserved publication controls. Worker `collect-output.test.ts`: **4 passed**.
- `tsc --noEmit` with the main-node, sandbox-worker, Console, SDK and SDK-consumer project configurations: **passed**. `node scripts/generate-sdk-wire-types.mjs --check`: **passed**. SDK build and `node --test packages/sdk/test/*.test.mjs`: **11 passed**.
- `git diff --check`: **passed**; integration working tree was clean before this evidence update. Temporary implementer `node_modules` symlink remains untracked and was not merged.

Full Node/worker suites were not rerun: earlier wider-suite failures remain
recorded above and are not passes. Full-process automatic normal-turn/teardown,
process-interruption/restart, actual Console interaction and live post-publication
TTL survival remain with the parent integration acceptance run. No push, deployment,
package publication, data migration or external Paperless deletion occurred.

### Live Collect all correction — 2026-11-03

Parent live Console/full-process verification reproduced `400 Invalid JSON body` on Collect all. The Node HTTP adapter exposes a non-null body stream for zero-byte POST requests, so the resource-access middleware parses the body and rejects it before directory collection. The earlier in-process Hono authorization probe and worker fixture omitted this combination. Approved regression seams: typed SDK through real Node HTTP + production resource middleware with real SQLite policy; Console action payload; existing actual Session/worker HTTP collection contract.

Impact before implementation: Console and SDK are the two interactive producers of this request and will send `{}`. The directory route has no input fields and its response, authorization, storage, snapshots, retention and lifecycle hooks stay unchanged. Platform-owned Agents, document extraction, package testing, schedules/background collection, integrations/publication, evaluations, delegation and local runtimes invoke the collection service directly or retain their existing unsupported result, so no request producer there changes. Existing Agent versions and Session snapshots need no migration. Old bodyless clients continue receiving the existing middleware error; this fix repairs current callers without widening shared parsing rules. REST/SDK mapping remains POST collect-directory → outputs.collectDirectory; Builder MCP: **no tool change**, because runtime collection is outside Builder configuration tasks.

Red evidence: real Node HTTP + SQLite resource middleware rejects SDK directory collection with `OpenMA 400: Invalid JSON body` under both `/v1` and `/v1/oma`; Console retry test fails because the outgoing POST lacks body `{}`.

Green evidence on `codex/paperless-live-fixes`, based on integrated `0cc495c`: `resource-access-boundary.test.ts`, `session-artifact-worker-contract.test.ts`, and `sdk-session-contract.test.ts` pass **156 tests**, with **1 intentional live-Paperless skip**. The new boundary test uses actual local Node HTTP listeners and production `NodeResourceAccess` with real SQLite under both public prefixes: SDK success, other-owner rejection, and malformed JSON/array/null rejection before dispatch. Its handler is deliberately the existing authorization probe, so actual collection remains established separately by the production Session route/worker contract. Console `Panels.test.tsx` passes **3/3**, including the exact empty JSON request body. Main-node/Console/SDK source and SDK consumer typechecks, SDK build, generated wire-type freshness, **11/11** built-SDK tests and `git diff --check` pass. Local listener checks require the existing host sandbox escalation; the initial restricted attempt hung on the denied listener and is not counted as a pass. Parent retains the fully booted Console/main-node/worker UAT; this correction does not claim that rerun complete. No push, deployment, publication or migration occurred. Temporary `node_modules` symlink remains untracked.

### Review corrections (2026-11-03)

See [integrated evidence](../evidence.md#review-corrections-2026-11-03): actual remaining collection budget is durably bound to the work item and enforced before artifact staging, with grown-file store/worker regressions; recovered reports persist stable terminal timestamps. Existing complete artifacts remain atomic and downloadable. Full-process acceptance remains separately recorded in the same evidence.

### Integrated local completion — 2026-11-03

Execution is done for the agreed isolated local implementation boundary. Full authenticated main-node process, separate external worker, real OpenSandbox/Paperless, live Console, retention/deletion, crash recovery and review corrections are recorded in [the integrated evidence](../evidence.md). Final code candidate: `2479c903`. Enterprise DEV/UAT and Azure AD OIDC remain separate unrun release gates; no deployment authority is implied.
