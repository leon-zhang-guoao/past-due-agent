# 02: Start a branch from selected Session outputs

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01: Branch a Session from a completed response
Spec: ../spec.md

## What to build

Let an operator explicitly select a collected output from the source Session and have that exact file or ZIP project become the starting workspace of a new Session Branch.

## Acceptance criteria

- [x] The branch flow shows outputs associated with the selected response and allows selecting outputs associated with another response in the same source Session.
- [x] The operator can explicitly select multiple outputs, without an implicit latest result, up to the combined 10-input limit.
- [x] A selected single file is copied into the new branch's clean workspace with its filename preserved.
- [x] A selected ZIP project is safely extracted into the workspace root with member paths preserved.
- [x] Unsafe paths, symlinks, corrupt archives, and configured extraction-limit violations are rejected before the branch starts.
- [x] The selected bytes are captured as part of branch creation, so expiry of temporary source outputs does not remove the branch inputs.
- [x] The source outputs remain unchanged, and new branch outputs are collected separately.
- [x] If an output is missing or cannot be materialized, branch creation reports a clear failure and does not leave a partial branch or silently start with an empty workspace.
- [x] Multiple selected inputs whose extracted paths collide are rejected without leaving a partial branch.
- [x] The Console shows the selected baselines before branch creation and the new Session opens for review.
- [x] REST behavior is exposed through matching typed SDK methods and DTOs; multiple Session outputs can be combined with multiple Saved Artifacts. Include a changeset if this ticket changes the public SDK.

## Verification

Use the real on-prem Node REST/SDK and sandbox worker contract to verify selected single-file and multi-file ZIP materialization, paths, source immutability, and temporary-output snapshotting. Verify invalid archive paths, symlinks, corrupt ZIPs, configured limits, missing outputs, and failed creation at the same boundary. Add Console UI coverage for explicit output selection.

## Comments
67ae51f Merge ticket 01: branch from completed responses

### Implementation impact review — `codex/session-branching-02`

- Console/API: Console explicitly selects a Session output; SDK `createBranch`
  accepts `artifact_ids`; the Node branch route validates, snapshots and stores
  the selected bytes before copying events or allowing the child to run.
- Runtime/storage: the durable branch baseline is independent of temporary
  output expiry, applied before the first ACP turn or managed sandbox turn, and
  removed on rollback or Session output-root deletion. Recovery uses a marker
  so it does not overwrite active workspace edits.
- Other producers/callers: agents, document extraction, packages, scheduled
  work, integrations, evaluation and delegation continue using the optional
  no-artifact branch path; no shared Session creation contract was tightened.
- Compatibility/retention: absent `artifact_ids` preserves ticket-01 behavior;
  source artifacts are read through tenant/session-scoped store validation;
  branch deletion recursively removes its baseline.
- REST/SDK review: matching request/response DTOs, generated wire types, SDK
  usage docs, SDK build and changeset are included.
- Builder MCP decision: **no tool change**. Builder tools do not create
  operator Session branches; this Operator Console/API workflow does not alter
  Builder configuration, validation, publication or testing responsibilities.
- Review fix: the API and SDK accept up to 10 Session outputs and Saved Artifacts combined. The Console allows multi-selection and shows all chosen inputs before branch creation. Normalization is shared across Session-output and Saved-Artifact reads while each source retains its own lookup/auth boundary. Combined files are checked for case-insensitive duplicate paths, file/directory prefix conflicts, file count, per-file bytes and total bytes before the staged baseline is committed. The REST catch path removes the branch and staged baseline on any failure.
- Updated verification: `sdk-session-contract.test.ts` exercises a ZIP output plus a single-file output and two Saved Artifacts, cross-input path collision rollback, combined input-count rejection, combined byte-limit rejection, and source retention. The Console test selects two outputs and two Saved Artifacts. Focused route tests pass (25 passed, 1 skipped); full main-node suite has separate unrelated failures recorded in `../evidence.md`.
- Scope: on-prem Node routes, local ACP runtime and Node-managed sandbox
  initialization only; no Cloudflare parity or deployment change.

### Verification and remaining integration review

- SDK → Hono → real Node route contract: `test/sdk-session-contract.test.ts`
  verifies selected single-file and ZIP snapshots, source expiry, invalid ZIP
  paths/symlinks/corruption, and cleanup on failed creation.
- Runtime bundle and ACP startup: `test/runtimes-route.test.ts` plus
  `writeBranchBaselineOnce` coverage verify delivery and one-time local staging.
- Managed sandbox contract: main-node RemoteSandboxProvider tests exercise
  `SandboxExecutor.writeFilesBytes` and its `sandbox.write_files` payload;
  sandbox-worker `OpenSandboxSessionRunner` tests exercise the actual worker
  processing with only `OpenSandboxClient` mocked, for successful binary and
  empty files plus provider failure reporting. These are split package-boundary
  tests; the attempted combined registry-to-worker Vitest draft hit the worker
  heap limit before executing and was removed. The actual registry call stages
  the branch baseline immediately after sandbox provisioning and before the
  Session turn is constructed.
- Checks passed: main-node route/runtime tests (27 passed, 1 skipped),
  RemoteSandboxProvider (8 passed), OpenSandboxSessionRunner (19 passed),
  Console selection test (6 passed), main-node/worker/Console typechecks,
  SDK generated-wire freshness, SDK build and CLI build. Console emits existing
  MSW warnings for unrelated unhandled metadata requests in the focused suite.
- Integrated on `codex/session-branching-integration` commit `59d186c`; the focused Node/worker/Console/SDK checks and broader-suite results are recorded in `.scratch/oma-session-branching/evidence.md`. No deployment or data migration was performed.
