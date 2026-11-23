# 05: Browse Artifacts beside their preview

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: None
Spec: ../spec.md

## What to build

Make the Artifacts page a compact master-detail workspace. Keep results and their Session grouping visible while the selected result previews in a right-side pane. Present the common Preview and Download actions together, and keep less frequent actions in a menu. Preserve the existing Paperless flow. Keep a stable detail action area that can later host App Share and Workbench Publish without exposing nonfunctional controls now.

## Acceptance criteria

- [ ] Preview opens in the Artifacts page's right-side detail pane; it does not open a modal.
- [ ] Selecting a different result updates the pane while keeping the list and search visible.
- [ ] Saved and Recent outputs have a clear selected-state treatment and group results by source Session.
- [ ] Preview and Download appear together as the primary actions. Recent outputs keep Save to Artifacts and Archive to Paperless in secondary actions; Saved Artifacts expose only applicable actions.
- [ ] The preview detail area has a stable action/header layout suitable for future Share and Publish actions; those actions are not shown until implemented.
- [ ] A narrow viewport shows the detail as a full-width view with a clear way back to the list.
- [ ] Recent output search still matches file name, Session name and Session ID. The Session details Preview flow and REST/SDK contracts remain unchanged.

## Verification

Use the Console package typecheck and a focused browser scenario where available. Confirm selection switching, saved and recent views, bundle download, narrow viewport navigation and the existing Paperless modal. This ticket changes no REST, SDK, worker, Agent or storage contract.

## Impact analysis

| Path | Impact |
| --- | --- |
| Console | Artifacts page list/preview composition and result action hierarchy change. Session details preview remains unchanged. |
| REST/SDK, Agent harness, worker collection, storage, expiry and authorization | No change; existing calls and response shapes are reused. |
| Paperless integration | Existing Recent outputs action and publication dialog remain available from the secondary-action menu; Saved Artifacts do not gain a new Paperless action. |
| Platform Agents, document extraction, package testing, scheduled work, evaluations and delegation | No change; these paths do not render the Artifacts library. |
| Historical data and Session deletion | No change; existing Artifact snapshots and Session provenance continue to drive the same UI. |

## Comments

- Claimed by Codex on `codex/oma-artifact-workspace`, based on merged main at `e90fbfe`.
- Read-only Standards and Spec review against `main` found no documented violations, actionable smells, missing requirements or scope creep.
- `pnpm --filter managed-agents-console typecheck` and `git diff --check` pass. Browser verification was not run, so execution remains `in-progress` pending UI verification.
