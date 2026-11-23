# Repository organization

Category: enhancement
Status: ready-for-agent
Execution: done

## Goal

Organize OMA's root files and make the main directories easier to navigate.
Preserve source history, document status, operational entry points and unrelated
working-tree changes.

## Scope and decisions

- Move loose design notes, legacy planning, discussions, report exports, branding
  and historical smoke results into named documentation directories.
- Keep root project identity, legal files, package/workspace files, tool-discovered
  configs, environment examples and Compose entry points in their current places.
- Add a documentation index and a repository placement guide. Keep `CONTEXT.md`
  authoritative for terminology and execution boundaries.
- Route new eval-smoke output to `artifacts/eval-smoke/`; preserve `OUT_PATH`,
  JSON result shape, case selection, API calls and exit-code behavior. Create
  output parent directories for default and explicit paths.
- Inspect and update references and relative links for every relocation.

## Impact analysis before changes

| Path | Impact |
| --- | --- |
| Developer docs / repository navigation | Changed: Markdown/HTML/SVG/PDF locations and navigation. Check all consumers and relocated relative links. |
| Eval-smoke CLI | Changed: default output path and parent-directory creation only. Verify through the actual executable with external HTTP mocked. |
| Console / API | No runtime source/config changes; only root README image references change. Site-specific logos stay in place. |
| Platform-owned Agents / document extraction | No records, managed skills, prompts, resource bindings or extractors change. |
| Package publication / testing | No CLI/SDK package source, publication inputs or version changes; no changeset. |
| Scheduled / background work | No scheduler/workflow changes. Search for callers of the smoke script and consumers of its output names. |
| Integrations / evaluations | Product APIs and result schema unchanged; historical reports retain their original bytes and failed outcomes. |
| Delegation / local runtimes | No runtime or delegation changes; review may use read-only Codex subagents. |
| Legacy versions / Session snapshots / recovery / retention | No storage contract, validation, data migration or deletion change. |
| Cloudflare / deployment | Config locations and deployment references retained; no parity work or deployment. |

## Acceptance

- [x] All 12 identified relocations have discoverable destinations; existing
  document status and report/binary contents remain intact.
- [x] Root READMEs reference the unchanged logo artwork at a verified local path
  and link to directory/documentation guidance. Browser rendering was not run.
- [x] Relevant links and textual references resolve from their new locations.
- [x] Running eval-smoke with no `OUT_PATH` produces its JSON under
  `artifacts/eval-smoke/`, not in the working-directory root.
- [x] Relative/absolute `OUT_PATH`, failed case exit status and missing required
  input rejection remain correct through the actual CLI.
- [x] New smoke artifacts are ignored; local task records remain versionable.
- [x] Package/config/deployment entry points and pre-existing unrelated edits
  remain unchanged.

## Verification boundary

For the script, execute `scripts/eval-smoke/run.mjs` in a temporary workdir and
observe files, JSON, exit codes and API request shape. Mock only the external
HTTP dependency; do not mock filesystem writes or output-path code. This verifies
the changed CLI contract, not deployed OMA evaluation execution. For relocations,
compare baseline bytes, inspect links and search consumers. See `evidence.md` for
the recorded results.
