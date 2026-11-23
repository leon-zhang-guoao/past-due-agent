# Session Branching and Artifact-Based Iteration

Category: enhancement
Status: ready-for-human

## Problem Statement

Agent Sessions use disposable sandboxes. When a sandbox is destroyed, its working files are not restored with the Session event history. Collected Session outputs can be downloaded and Saved Artifacts can be reused by people, but neither is automatically materialized into a later sandbox. A user who wants to improve a prototype can therefore lose the editable project state between iterations. If an iteration makes the result worse, there is also no way to start a new Session from the conversation state at a previously successful response.

## Solution

Let users explicitly choose prior outputs as the file baseline for another iteration. They can continue the current Session with a clean sandbox workspace or create a new Session Branch from a selected completed response. A branch carries the source Session's event history through that response, keeps the same concrete Agent and Environment snapshots, and records its relationship to the source. The user explicitly selects which output Artifact(s) to copy into the branch; the original Session and Artifacts remain unchanged.

The initial artifact inputs are a single file or a ZIP project package. ZIP members are safely extracted into the new workspace root. Branch creation opens the new Session so the user can review the inherited context and send the next message.

## User Stories

1. As an operator, I want to choose a prior output when continuing a Session, so that a newly created sandbox can continue from a prototype after the previous sandbox is gone.
2. As an operator, I want to choose the starting Artifact for each iteration, so that the Agent works from the version I selected rather than an implicit latest output.
3. As an operator, I want to start an iteration from a single file, so that I can improve a standalone deliverable.
4. As an operator, I want to start an iteration from a ZIP project package, so that the Agent can work with the project's files and directory structure together.
5. As an operator, I want selected inputs copied into a clean workspace, so that stale sandbox files do not silently mix with the chosen baseline.
6. As an operator, I want to create a Session Branch from a completed response, so that I can explore a different direction from a known point in the conversation.
7. As an operator, I want a branch to include the source history through the selected response, so that the new Agent starts with the relevant discussion and tool results.
8. As an operator, I want later source Session events excluded from the branch, so that a worse iteration does not contaminate a restart from an earlier response.
9. As an operator, I want the branch to use the source Session's Agent version and Environment snapshot, so that the branch starts with the same execution configuration.
10. As an operator, I want to choose outputs associated with the selected response, so that files produced at the branch point are easy to find.
11. As an operator, I want to choose an output from another response in the source Session, so that I can pair an earlier conversation point with a better or more relevant project version.
12. As an operator, I want to choose Saved Artifacts I am authorized to use, so that a project from another Session can become a branch input.
13. As an operator, I want a selected temporary output copied during branch creation, so that the new branch remains usable after the source output expires.
14. As an operator, I want unsafe ZIP entries rejected, so that extraction cannot write outside the branch workspace or overwrite protected paths.
15. As an operator, I want the source Session and branch to link to each other and identify the branch response, so that I can compare paths and return to the source point.
16. As an operator, I want to review the new branch before sending its next message, so that I can confirm its inherited context and selected files.
17. As an operator, I want branch creation to fail clearly if a selected Artifact cannot be read or safely materialized, so that I do not mistake an empty workspace for a successful restoration.
18. As an operator, I want the original Session history and source Artifacts to remain unchanged, so that branching cannot damage the path I am preserving.
19. As a maintainer, I want ordinary Session creation and legacy Session snapshots to work without branch metadata, so that existing Session producers remain compatible.
20. As an operator, I want to choose an authorized Saved Artifact for same-Session iteration, so that a reusable project from another Session can seed the next clean sandbox generation.

## Implementation Decisions

- Target the on-premise Node execution path, including its Console, REST API, typed SDK, Session event log, Artifact services, and sandbox worker/runtime wiring. Cloudflare parity is not implied.
- Represent a branch as a distinct Agent Session with durable provenance to its source Session and selected completed response. Preserve source and branch histories independently.
- Copy the complete source event prefix through the selected response into the branch, including user messages, assistant responses, tool calls, and tool results. Exclude subsequent source events.
- Bind the branch to the source Session's concrete Agent version and Environment snapshot. Later configuration changes do not alter the branch.
- Keep same-Session iteration and Session Branching as separate operations. Selecting an older Artifact for same-Session iteration changes the file baseline; it does not rewrite the Session event log. To restart conversational context at an earlier response, create a Session Branch.
- Require explicit Artifact selection for each iteration. Do not automatically choose the latest output.
- Allow same-Session iteration to use either a collected Session output or a Saved Artifact the caller can use.
- Allow selection from multiple outputs associated with the branch response or other responses in the same source Session, and multiple Saved Artifacts the caller has permission to use. Session outputs and Saved Artifacts may be combined in one branch selection.
- Limit each branch selection to 10 total inputs across Session outputs and Saved Artifacts. Enforce existing per-file, total-byte, and file-count extraction limits across the combined workspace, and reject case-insensitive destination path conflicts before committing the baseline.
- Materialize all selected input bytes into a clean branch workspace atomically. Keep source Artifacts immutable and collect subsequent outputs as new results.
- Support a single-file input or ZIP project package initially. Preserve ZIP relative paths, extract at the workspace root, and reject unsafe paths, symlinks, corrupt archives, and entries that violate configured extraction limits. Reconcile byte and file limits with existing Artifact contracts rather than inventing unbounded behavior.
- Snapshot selected temporary Session outputs as part of branch creation so the new branch does not depend on the temporary source output's retention period.
- Open the new Session after branch creation; the user reviews the inherited context and sends the next message.
- Provide navigation from a branch to its source Session and response, and from the source response to its child branches.
- REST changes must have matching typed SDK methods and DTOs. Builder MCP decision: **no tool change**. Branching and Session output reuse are Operator collaboration tasks; they do not configure, validate, publish, or maintain Agent definitions.
- Preserve normal Session creation behavior for existing callers, including platform-owned/internal Session producers, document extraction, schedules/background work, evaluations, delegation, and local runtimes.
- Before implementation, reconcile this feature with the existing Artifact management contract for authorization, retention, bundle shape, limits, and deletion behavior.

## Impact Analysis

| Path | Impact |
|---|---|
| Console / Operator API | Add explicit baseline selection, response-based branch creation, and branch navigation. |
| Platform-owned Agents | No intended feature behavior change. Audit their Session creation paths to ensure branch-only inputs remain optional. |
| Document extraction | No intended feature behavior change. Preserve its existing Session bootstrap and output handling. |
| Package publication/testing | Public SDK changes require matching methods/types, generated type updates, consumer coverage, and a changeset. Internal packages do not publish. |
| Scheduled and background work | No intended behavior change. New sessions from schedules and background jobs remain ordinary Sessions unless an explicit branch request is made. |
| Integrations | No intended behavior change. Integration-created Sessions remain compatible; Artifact access still follows existing authorization. |
| Evaluations | No intended behavior change. Evaluation Sessions do not inherit user Session history or Artifacts implicitly. |
| Delegation | No intended behavior change. Delegated Sessions remain independent unless an explicit branch operation is exposed to them in future scope. |
| Sandbox-backed Node runtimes | Must materialize chosen inputs into every newly provisioned sandbox that executes the branch or same-Session iteration. |
| ACP local runtime | Same-Session baseline reset is deferred: the ACP runtime keeps a persistent daemon-owned working directory and has no safe reset operation that preserves conversation state. Baseline selection returns a clear `409` for these Sessions until a reset/resume contract is designed. |
| Cloudflare execution | Out of scope unless separately requested. |

## Testing Decisions

- Use the highest practical contract seam as the primary verification: real on-prem Node REST routes called through the typed SDK, connected to the sandbox worker/runtime path that materializes the selected bytes. Mock only the external sandbox provider or model dependencies required for deterministic execution; do not mock away Session validation, Artifact authorization, event-prefix selection, or file materialization.
- Add Console UI tests for choosing a response, explicitly selecting an Artifact, creating a branch, and navigating between source and branch. These tests may control API responses; the REST/SDK and worker contract is independently verified at the real Node boundary.
- Verify that the branch contains all events through the selected response and no later events, preserves pinned Agent and Environment snapshots, records navigable provenance, and leaves the source Session unchanged.
- Verify branch completion-barrier lookup across paginated event histories longer than 1,000 records.
- Verify multiple selected single files and valid multi-file ZIP packages from Session outputs and Saved Artifacts appear together with expected paths in the new sandbox workspace. Include temporary outputs copied during branch creation and Saved Artifacts from another Session.
- Verify the combined 10-input, byte, file-count, and path-conflict limits; a conflicting or over-limit selection must not leave a partial branch.
- Verify unauthorized Saved Artifacts, missing or expired source outputs, corrupt ZIPs, traversal paths, symlinks, and configured extraction-limit violations are rejected without leaving a partial branch or silently starting with an empty workspace.
- Verify same-Session iteration uses the explicitly selected baseline after sandbox recreation and does not alter the event log.
- Verify ordinary Session creation and representative neighboring/internal Session producers remain compatible. Use real service validation for changed contracts and test legacy Sessions without branch metadata.
- Do not treat unit tests or Console mocks alone as proof of the complete behavior. Record the actual Node/SDK and worker scenario, Console results, checks not run, and any environment limitations separately.

## Out of Scope

- Cloudflare `apps/main` parity.
- Changing the Agent version or Environment during branching.
- Merging histories or workspaces from multiple Sessions.
- Implicitly carrying all sandbox files or automatically selecting the latest Artifact.
- Rewriting or truncating the source Session history.
- Publishing or deploying a generated application.
- Adding branch or Artifact reuse tools to Builder MCP.

## Further Notes

- The user confirmed the product direction and the test seams: Node REST/SDK plus sandbox worker as the primary contract, with Console UI tests for selection and navigation.
- Source/branch retention behavior after archival or deletion follows existing Session and Artifact lifecycle contracts.
- Saved Artifacts are valid explicit baselines for same-Session iteration, as well as for Session Branches. This was confirmed in implementation ticket 04.
- Same-Session iteration baselines apply to sandbox-backed Node Sessions. ACP local runtime Sessions use a persistent daemon-owned working directory and do not expose a safe idle-only workspace reset operation that preserves the ACP conversation. They receive HTTP 409 for iteration-baseline requests; ACP reset support is deferred as a separate runtime feature and is not claimed here.
- Integrated implementation is complete on `codex/session-branching-integration` at `59d186c`; evidence and broader-suite limitations are recorded in `evidence.md`. No deployment or data migration was performed.
- Existing Artifact management work lives in the local tracker; its in-flight files were left untouched.
