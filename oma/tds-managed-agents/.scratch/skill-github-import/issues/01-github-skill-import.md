# 01: Import a Skill from GitHub through the governed Workspace flow

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: None
Spec: ../spec.md

## What to build

Add an authenticated GitHub Skill import preview and confirmation flow to the Skill page and Ask OMA. Resolve supported public GitHub identifiers/URLs to immutable commits, find and select valid Skill directories, preview exact file contents/metadata/security findings/compatibility notes, and create a normal versioned Workspace Skill only after explicit user confirmation. Reuse the existing Skill validation, governance and persistence boundary so ZIP, file-based and GitHub creation have consistent BLOCK/T1/T2 behavior. Store source provenance for imported versions. Keep Ask OMA access narrow and do not execute repository code.

Use the [interactive Console design prototype](../github-import-design.html) as the visual and interaction reference, adapting it to the existing Console components. The prototype's example repository, findings and install action are simulated; implement the real states from service responses.

## Acceptance criteria

- [ ] A Business user can submit a supported public GitHub repository identifier or URL and see valid Skill candidates resolved against an immutable commit.
- [ ] A single Skill is discoverable directly; repositories containing multiple Skills require an explicit selection. Imported paths are normalized under the selected Skill root.
- [ ] Preview shows the selected path, commit, metadata, files, license when present, governance findings, and detectable compatibility limits before any persistence.
- [ ] The Console presents repository input, candidate selection, review, visibility and explicit confirmation; a source/Skill change invalidates the previous review, and back/retry actions preserve a clear path to correction.
- [ ] The review displays actionable BLOCK findings and disables installation; T1/T2 findings remain advisory. Pending, failed or unavailable scans cannot be shown as a successful check or permit installation.
- [ ] Loading, empty, invalid-input, authorization, retrieval and scan-error states are understandable and recoverable. The flow has accessible labels, keyboard focus and a usable desktop layout.
- [ ] Prototype-only sample findings, check-result selector and simulated install outcome do not appear as actual production results; the existing ZIP upload remains available.
- [ ] The confirmed installation creates one versioned Workspace Skill with source repository/path/commit provenance and normal creator/visibility authorization.
- [ ] BLOCK findings reject installation without partial persistence; T1/T2 findings remain advisory under the current governance policy.
- [ ] Benign Python comments/docstrings do not cause a credential BLOCK absent an actual secret; true credential patterns remain blocked.
- [ ] Unsupported hosts, redirect escape, path traversal, invalid Skill roots, excessive files/bytes, retrieval failures and commit mismatch fail clearly and leave no partial Skill.
- [ ] Ask OMA can prepare the preview but cannot persist until explicit user confirmation; it gains no arbitrary shell, network or repository credential access.
- [ ] GitHub import, ZIP upload and JSON file-based creation have consistent governance outcomes; existing ZIP and file-based API behavior remains compatible.
- [ ] Imported assets mount through the existing runtime when explicitly bound to an Agent; plugin commands/hooks/agents are not falsely reported as installed.
- [ ] Existing Agent versions and Session snapshots remain unchanged; new binding follows normal version and Session lifecycle.
- [ ] Console, Main Node API, SDK, Ask OMA and Builder MCP impact reviews are recorded for any REST contract change.

## Verification

Use the spec's confirmed primary seam: authenticated Main Node preview and confirmed import with deterministic GitHub HTTP fixtures, production-relevant Skill governance enabled, and real Skill persistence. Assert external responses, persisted normalized files/provenance and no writes on blocked or canceled installs. Verify one supported Skill repository, a nested directory and multiple candidate plugin/repository. Include security and authorization negatives, ZIP/JSON neighboring flows, Ask OMA explicit confirmation, SDK/Builder MCP REST contract consistency and imported Skill runtime mounting. Do not execute imported scripts. Record unrun integration checks and evidence in the effort's evidence file.

Exercise the Console flow with service-backed states and inspect it at common desktop widths, including keyboard navigation, BLOCK, advisory, loading and error recovery. The prototype itself has passed source lint only; its browser review was blocked and is not acceptance evidence.

## Comments

- 2026-11-03: Claimed in current checkout (`main`). Primary test seam is the authenticated Node Skill route. The first unsupported-source test reproduces the absent route (404). Use direct Vitest while the pnpm wrapper's dependency check is unable to reach the registry; do not allow it to remove existing modules.
- 2026-11-03: The maintainer narrowed Console support to desktop Web App; mobile is not required in the current scope.
