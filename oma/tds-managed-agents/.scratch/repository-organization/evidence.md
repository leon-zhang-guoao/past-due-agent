# Repository organization evidence

## Delivered

- Relocated 12 files using the map in `docs/repository-layout.md`.
- Reduced root tracked files present on disk from 42 to 31. Existing package,
  workspace, test, migration and Compose entry points retain their paths.
- Added the documentation index and placement guide, linked from both READMEs,
  CONTRIBUTING.md and a three-line project-navigation pointer in AGENTS.md.
- Default eval-smoke output is now under `artifacts/eval-smoke/` relative to the
  caller's working directory. Explicit relative/absolute `OUT_PATH` values retain
  their destinations; output parent directories are created automatically.

## Before / after reproduction

Boundary: run the actual `scripts/eval-smoke/run.mjs` executable in an isolated
temporary working directory, with only the external HTTP calls mocked.

Before the script change, the new default-output regression failed: the workdir
contained `eval-smoke-<timestamp>.json` instead of an `artifacts/` directory.
After the change, the same test passed.

`node --test scripts/eval-smoke/run.test.mjs`: **5 passed, 0 failed**.

1. Default output resides under `artifacts/eval-smoke/` with valid result JSON.
2. Relative `OUT_PATH` is honored and missing parents are created.
3. Absolute `OUT_PATH` is honored.
4. A failed case writes its failure evidence and exits with status 1.
5. A missing required API key is rejected with status 2 before output creation.

The fake HTTP dependency checks the expected API origin, authentication header,
create-run payload and poll endpoint. Tests do not mock the filesystem or path
selection. They do not verify a deployed OMA Eval Run.

## Relocation and compatibility checks

- All 12 destination files were checked against pre-change bytes. Nine remain
  byte-identical. Three Markdown documents differ only by five explicit reference
  repairs. Historical JSON outcomes, HTML, SVG and PDF are unchanged.
- 70 local Markdown/HTML references across the navigation, affected READMEs and
  relocated documents were checked: **zero broken targets**.
- Reference searches found old paths only in the intentional old/new location map.
- New eval-smoke artifacts and legacy root smoke filenames are ignored by Git.
  Archive files, relocated sources and `.scratch/` records remain versionable.
- Existing manifests/lockfiles, TypeScript/Drizzle/test configs, Compose files,
  main-node/Cloudflare source, deployment assets and workflow files have no task
  changes.
- All ten baseline files belonging to earlier work were checked unchanged:
  sandbox-worker documentation and user service, the earlier MCP research note,
  and the seven engineering setup guides. The task's AGENTS.md delta was compared
  against its already-modified baseline rather than treating prior edits as new.
- `node --check scripts/eval-smoke/run.mjs`: passed.
- `git diff --check`: passed.

## Independent review

- Standards: fresh-context read-only review; **zero actionable findings**.
- Spec: separate fresh-context read-only review; **zero actionable findings**.
- Both reviewers verified relocation preservation, scope and links. Completion
  evidence was pending during their review and is recorded in this file.

## Limits and delivery state

No full application suite, browser runtime, live evaluation target or deployment
was exercised. The change is documentation/file placement plus a local CLI
output contract; its actual command boundary was tested. No data migration,
package publication, remote issue/PR creation, Git commit or deployment occurred.
