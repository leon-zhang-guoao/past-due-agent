# 03: Start a branch from a Saved Artifact

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02: Start a branch from selected Session outputs
Spec: ../spec.md

## What to build

Let an operator choose a Saved Artifact from another Session as the baseline for a new Session Branch, while preserving the Artifact library's existing authorization and immutability rules.

## Acceptance criteria

- [x] The branch selector can find Saved Artifacts from other Sessions that the caller is authorized to use.
- [x] The operator explicitly chooses the Artifact; no Saved Artifact is attached implicitly.
- [x] A selected single-file or ZIP Saved Artifact is copied into the branch workspace using the materialization behavior established for Session outputs.
- [x] Artifact `use` authorization is checked when it is selected and copied; unauthorized Artifacts cannot be used by changing or guessing an identifier.
- [x] Multiple selected Saved Artifacts can be combined with selected Session outputs, within the total 10-input bound, and remain usable independently of their source Session and Saved Artifact lifecycle.
- [x] The Saved Artifact remains unchanged, and subsequent outputs belong to the new branch.
- [x] Missing, unreadable, or unauthorized Artifacts fail clearly without leaving a partial branch or an empty-workspace success.
- [x] The Console identifies each selected Saved Artifact and its source Session before branch creation.
- [x] Destination path conflicts across selected Session outputs and Saved Artifacts fail atomically.
- [x] REST behavior is exposed through matching typed SDK methods and DTOs. Include a changeset if this ticket changes the public SDK.

## Verification

Verify through the real Node REST/SDK and sandbox worker path using Saved Artifacts from another Session, including both single-file and ZIP inputs. Exercise authorized use, unauthorized use, and unavailable content with production-relevant resource authorization. Add Console UI coverage for finding and selecting a Saved Artifact.

## Comments

### Impact and contract review — `codex/session-branching-03`

- Console/API: the branch picker combines same-Session outputs with Saved Artifacts returned by `GET /v1/artifacts?use=true`; the latter applies Artifact `use` filtering before listing. Branch creation accepts explicit `artifact_ids` and `saved_artifact_ids`; the typed SDK exposes `artifacts.listUsable()` and `sessions.createBranch({ artifactIds, savedArtifactIds })`.
- Authorization/storage: the Node branch callback resolves the live `NodeResourceAccess` context and calls `NodeArtifactLibrary.readForUse`, which enforces `decideResourceAccess(..., "use", "artifact", ...)` against the saved ownership record before reading its immutable BlobStore bytes. `NodeSessionBranchBaselineStore` safely snapshots a single file or extracts a ZIP through the existing path, symlink, corruption, duplicate, and configured-limit checks. It writes a separate branch-owned baseline; no Saved Artifact write or source Session lookup is needed after snapshotting.
- Compatibility: existing `artifact_ids` for collected Session outputs is unchanged. Saved Artifact inputs use a separate `saved_artifact_ids` array and can be combined with Session outputs. Ordinary Session creation and ticket-02 output branching remain unchanged. Runtime baseline detection uses the branch metadata's combined artifact ID list.
- Other paths: platform-owned Agents, document extraction, packages, schedules/background jobs, integrations, evaluations, delegation and local runtime producers are unaffected; only explicit Operator branch creation invokes this optional baseline capability. The branch baseline is materialized by the existing Node sandbox/worker path. Cloudflare parity is out of scope.
- REST/SDK: request field, typed response/options, `listUsable`, SDK docs, generated-wire freshness, and a public SDK patch changeset are included.
- Builder MCP decision: **no tool change**. Branching is an Operator collaboration workflow, not Agent configuration, validation, publication or maintenance.
- Review fix: Saved Artifacts are now accepted as an array, can be combined with multiple Session outputs in the same request, and share the total maximum of 10 explicit inputs. Each Saved Artifact is independently re-authorized through `NodeArtifactLibrary.readForUse`; selected bytes are merged into the branch baseline only after collision and combined-limit validation. One Saved Artifact continues to be returned in the legacy `saved_artifact_id` response field as well as the new `saved_artifact_ids` array.
- REST/SDK assessment: `POST /v1/sessions/:id/branches` request and response were expanded; SDK `sessions.createBranch` and `CreateSessionBranchResponse` expose matching typed arrays, while the SDK retains the prior `savedArtifactId` convenience option. Existing changesets already declare SDK minor changes; no new changeset was needed. Builder MCP remains **no tool change** because Saved Artifact selection is an Operator collaboration action.

### Verification

- SDK → Hono → Node branch route: `apps/main-node/test/sdk-session-contract.test.ts` creates a real Saved Artifact, sets ResourceAccess to `enforce`, derives the user context through `NodeResourceAccess.context`, and uses the production `NodeArtifactLibrary.readForUse` policy in the snapshot callback. Authorized use creates a branch containing `main.py`; a guessed unavailable ID returns 422 and leaves no additional Session. This test also verifies single-file workspace materialization.
- Real Artifact REST/SDK policy: `apps/main-node/test/sdk-artifact-library-contract.test.ts` verifies owner `listUsable`/`readForUse`, viewer exclusion, and guessed ID denial under enforced resource access. It snapshots an authorized ZIP and single file into branch baselines, checks ZIP member paths, and confirms saved bytes remain readable after source output and Session deletion.
- Runtime worker: `pnpm --filter @open-managed-agents/sandbox-worker exec vitest run src/opensandbox-session-runner.test.ts` — 19 passed. Node contracts including the existing branch baseline runtime scenario and saved Artifact contracts — 22 passed, 1 skipped.
- Console: `pnpm --filter managed-agents-console exec vitest run src/pages/SessionDetail.attachments.test.tsx` — 6 passed; selected Saved Artifact displays filename and source Session and sends `saved_artifact_id`.
- Checks: main-node and sandbox-worker typechecks, SDK build, `pnpm --filter @openma/sdk check:wire-types`, SDK type tests, Console typecheck/build, and `git diff --check` passed. Console build reports existing mixed static/dynamic import and oversized-chunk warnings; its output completed successfully.
- Integrated verification on `codex/session-branching-integration` commit `59d186c` passed. API authorization, multiple input merge, Console, worker, SDK and type checks are recorded in `.scratch/oma-session-branching/evidence.md`. No deployment or data migration was performed; worker and API boundaries were verified in their existing contract suites rather than a deployed end-to-end environment.
