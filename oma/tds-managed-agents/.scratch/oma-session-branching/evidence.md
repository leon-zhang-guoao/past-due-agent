# Integrated review-fix evidence

Integrated candidate: `codex/session-branching-integration` at `59d186c` (review-fix merge, based on `03ffb1b`).

## Impact and contract decisions

| Path | Impact | Evidence / reason |
|---|---|---|
| Console / Operator REST | Branch selection accepts multiple explicit inputs; completion lookup pages until the idle barrier. | Console and Node SDK→Hono→REST contract tests below. |
| SDK | `createBranch` now types `artifactIds` and `savedArtifactIds`; the previous `savedArtifactId` option remains supported. Branch response exposes `saved_artifact_ids` and keeps the singular response alias for one Saved Artifact. | SDK build, generated-wire freshness and full SDK suite. |
| Builder MCP | **No tool change.** These are Operator collaboration actions, not Agent configuration, validation, publication or maintenance tasks. | Spec and tickets 01–03. |
| Platform-owned Agents, document extraction, Package publication/testing, scheduled/background work, integrations, evaluations and delegation | No intended behavior change. Branch input remains optional and ordinary Session creation is unchanged. | The changes are confined to explicit branch request handling, baseline storage/materialization and Console Operator UI. |
| Sandbox-backed local runtimes | Same-Session iteration baseline remains supported through the existing runtime-generation hook. | `node-session-iteration-baseline-policy.test.ts` and sandbox-worker runner test. |
| ACP local runtime | Explicitly out of this ticket's supported iteration-baseline scope. Existing route returns HTTP 409. ACP daemon `session.start` is idempotent and bundle materialization occurs before the first spawn; the persistent daemon CWD may also hold ACP state. There is no supported idle-only workspace reset seam that guarantees chat history preservation, so reset delivery is deferred to a separate runtime feature. | Clarified in spec and ticket 04. No unsafe reset command was added. |
| Cloudflare execution | No change; out of scope. | On-prem Node target only. |

Branch input contract: `artifact_ids` and `saved_artifact_ids` may be combined, with at most 10 total unique inputs. Each source is read through its existing source/auth boundary. The merged file set is validated for path collisions (including file/directory prefix conflicts), per-file/total bytes, and total file count before baseline commit. A failure removes the branch and its staged baseline.

REST/SDK assessment: the branch request/response changed and matching typed SDK support and usage docs were updated. Existing `.changeset/session-branching-response.md` and `.changeset/session-branch-output-baseline.md` already declare SDK minor changes; the latter also includes its CLI patch. Builder MCP: no tool change, rationale recorded above.

## Passing checks

| Check | Result |
|---|---|
| Integrated Node tests: `test/sdk-session-contract.test.ts`, `test/sdk-artifact-library-contract.test.ts`, `test/runtimes-route.test.ts`, `test/remote-sandbox-provider.test.ts`, and `test/node-session-iteration-baseline-policy.test.ts` | 5 files passed, 44 passed / 1 skipped. Covers SDK→Node REST branch creation, exact event prefix, >1,000 events before idle, accepted branch follow-up user message, two Session outputs plus two Saved Artifacts, path-collision rollback, combined input limit, combined byte limit, and source immutability. |
| `pnpm --filter @open-managed-agents/main-node exec vitest run test/node-session-iteration-baseline-policy.test.ts` | 2 passed. |
| `pnpm --filter managed-agents-console exec vitest run src/pages/SessionDetail.attachments.test.tsx -t 'branches from a selected response'` | 1 passed; verifies selection of two outputs and two Saved Artifacts, request arrays, and branch/source navigation. |
| `pnpm --filter @open-managed-agents/sandbox-worker exec vitest run src/opensandbox-session-runner.test.ts` | 19 passed; worker-side materialization boundary. |
| `pnpm --filter @open-managed-agents/main-node typecheck` | Passed. |
| `pnpm --filter managed-agents-console typecheck` | Passed. |
| `pnpm --filter @open-managed-agents/sandbox-worker typecheck` | Passed. |
| `pnpm --filter @openma/sdk test` | Passed: 4 Node contract files, 45 passed / 1 skipped; 11 SDK Node tests passed; includes wire freshness, build and SDK type tests. |
| `pnpm --filter @openma/cli build` | Passed. |
| `pnpm --filter managed-agents-console build` | Passed with existing mixed static/dynamic import and large-chunk warnings. |
| `git diff --check` | Passed on the integrated review-fix branch after ticket/spec/evidence closeout edits. |

The focused test seams use production Session validation and the real Hono route. Existing saved-artifact contract coverage in the main-node suite uses enforced ResourceAccess and `NodeArtifactLibrary.readForUse`; the multi-input route test verifies that every selected Saved Artifact is independently sent through the injected production callback and that merge conflicts roll back the created Session.

## Broader checks and environment findings

- Full main-node suite: 97 files passed, 9 failed, 8 skipped; 825 tests passed, 23 failed, 15 skipped. Failures are in `crash-recovery.test.ts` (5), `environment-work-repo.test.ts` (1), `eval-deployment-snapshot.test.ts` (2), `install-bridge.test.ts` (8), `node-session-router-interrupt.test.ts` (1), `promote-sandbox-file.test.ts` (1), `resource-access-route.test.ts` (3), `session-file-quota.test.ts` (1), and `tenant-membership-routes.test.ts` (1). The changed SDK Session contract file passed. Resource-access failures reproduce in isolation and concern workspace administrator role ceilings/ownership transfer, not Saved Artifact `use` authorization; the changed branch and baseline files do not touch that route/policy. No claim that the complete main-node suite passes.
- Full Console suite: 47 files passed, 2 failed; 236 tests passed, 3 failed. Failures are two PaperlessDocumentPicker tests and one credential-update payload expectation. The branch UI test passed in the isolated rerun; the full Console run also passed it when run alone.
- Full sandbox-worker suite: 9 files and 60 tests passed; one test failed in `config.test.ts` because its first fixture supplies `OMA_WORKER_ID` but omits the now-required `OMA_WORKER_NAME`. The actual OpenSandbox runner suite passes 19/19.
- `pnpm run typecheck:node` stops in unmodified `packages/sandbox/src/orchestrator.test.ts`: its `SandboxExecutor` mock lacks `exec`, `readFile`, and `writeFile`. Direct main-node, sandbox-worker, and Console typechecks pass.
- No deployment or data migration was performed.
