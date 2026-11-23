# 01: Keep the Artifacts preview workspace stable

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Keep the Artifacts results and preview within a stable, viewport-aware workspace. The results column scrolls independently while the single preview stays at the workspace height. Group results by Session: expand the newest Session with results by default, keep older Sessions collapsed, and let users expand multiple groups while using Preview or Download from any expanded group.

## Acceptance criteria

- [x] Adding or loading many Session groups does not make the Artifacts page or preview grow with the full results list; the results list scrolls inside the workspace.
- [x] The preview remains sized to the workspace while the results list scrolls and groups expand or collapse.
- [x] In Saved Artifacts, the Session with the newest saved artifact is expanded by default; older Session groups start collapsed.
- [x] In Recent Session outputs, the Session with the newest collected artifact is expanded by default; older Session groups start collapsed.
- [x] When search results are initially rendered, the newest Session represented in those results is expanded by default; no group is expanded when there are no results.
- [x] Session groups can be independently expanded and collapsed, and expanding one does not close another.
- [x] Preview from any expanded group selects that artifact in the single preview area; Download remains available without opening a preview.
- [x] Searching, loading more results, and updating list data do not reset a user's explicit group expansion choices.
- [x] Narrow-screen list-to-preview navigation remains usable.
- [x] Group controls expose their expanded state and work with keyboard and assistive technology.

## Verification

Use the existing Artifacts page Console interaction test boundary with representative Saved Artifacts and Recent Session outputs. Verify default group state, independent group expansion, Preview selection, Download availability, and that the list scrolls within a workspace that remains stable as results grow. Include keyboard-accessible group interaction. No API or SDK contract tests are needed because this change does not alter those contracts.

## Comments

- Claimed by Codex on `main`; implementing the agreed Console-only Artifacts workspace change.
- Acceptance criteria verified at the Artifacts page Console interaction boundary; see `../evidence.md` for checks, full-suite failures, impact exclusions, and the unrun manual browser limitation.
