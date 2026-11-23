# Matt skills setup audit

## Scope and baseline

This change updates the developer's Codex skills installation and adds OMA's
repository configuration. It does not change OMA's managed skill registry or
any Agent, Session, database, runtime, deployment, or public package.

Baseline: OMA had no `docs/agents/` configuration or repository skill directory.
The local Codex installation contained an older partial copy of Matt's skills;
`grill-with-docs` referenced the missing `grilling` skill. There was no registered
`mattpocock` marketplace or official Matt plugin.

## Impact analysis before repository adaptation

| Path | Impact and verification scope |
| --- | --- |
| Developer Codex, including voice-directed work | Changed: official plugin, invocation policies, task storage, context and verification instructions. Verify through Codex's actual skill discovery for this repository. |
| Console / public API | No application behavior change. Future developer work uses the existing on-premise impact and verification requirements. |
| Platform-owned Agents / document extraction | No Agent configuration or skill binding changes. These remain mandatory impact-matrix rows for future shared-contract changes. |
| Package publication / testing | No CLI/SDK source or package versions changed; no changeset required. Record applicable package checks in the verification guide. |
| Scheduled / background work | No schedules, workflow definitions or workers changed. |
| Integrations / evaluations / delegation | OMA integration, evaluation and delegation contracts are unchanged. Codex subagent guidance changes only developer collaboration. |
| Local OMA runtimes | No sandbox, ACP, vault or runtime configuration changes. |
| Historical Agent versions / Session snapshots | No data migration or validation tightening; existing snapshots and recovery behavior are untouched. |
| Cloudflare | Not an implementation or verification target of this setup. |

## Installation provenance

- Source: <https://github.com/mattpocock/skills>
- Plugin: `mattpocock-skills@mattpocock`, enabled, version **1.3.2**.
- Upstream revision inspected: `a496f5513d4a4cf889bc48e189e579f4b0bdf6aa`.
- Revision date: 2026-10-29.
- The official plugin manifest declares 27 engineering/productivity skills.
  Other experimental directories in the repository are not part of that manifest.
- Installation uses the official Git marketplace, rather than a local snapshot.
  This revision is an audit baseline, not a permanent version pin.
- All declared skill files were compared byte-for-byte with the inspected source.
- 18 old skill directories were moved to a timestamped directory under
  `~/.codex/skill-backups/`; its `migration.json` records source paths and file
  SHA-256 hashes. Backups are outside skill-discovery directories.
- The old `resolving-merge-conflicts` skill was also archived: upstream removed
  it in v1.3.0 and marks it unmaintained. No replacement skill is required.

## Project choices

- Task tracker: local Markdown, explicitly selected by the maintainer; see
  [issue-tracker.md](issue-tracker.md). Change this file if the maintainer chooses
  GitHub Issues or another tracker; do not operate two independent task lists.
- Triage: upstream default state names plus `bug` / `enhancement` categories.
- Domain layout: retain the existing shared `CONTEXT.md` and `docs/adr/`.
  The upstream `GLOSSARY.md` convention is explicitly mapped to `CONTEXT.md`.
- Preserve original invocation policies. This setup does not implement an
  automatic cross-skill orchestrator or claim that user-only skills auto-run.

## Verification record

- Passed: all files in the 27 manifest-declared skill directories match the
  inspected upstream revision byte-for-byte.
- Passed: the migration verified SHA-256 hashes after moving all 18 old
  directories. No duplicate Matt skill copies remain in the checked user skill
  directories; unrelated skills remain installed.
- Passed: a fresh Codex CLI 0.156.1 app-server, initialized with the real user
  configuration, returned 27 enabled Matt skills for this repository through
  `skills/list` with `forceReload: true`, with no skill parsing errors.
  All carry plugin ID `mattpocock-skills@mattpocock` and qualified names such as
  `mattpocock-skills:implement-spec`.
- The first sandboxed discovery attempt could not initialize Codex's SQLite
  state directory. The same read-only protocol check succeeded with the required
  filesystem access; it did not start a model task.
- Passed: seven project guides, all ten relative Markdown links, the five
  AGENTS.md configuration pointers, and eight package-script references were
  checked. `git diff --check` passed. A representative `.scratch/` spec path is
  not ignored by Git.
- Passed: all 16 user-only skill policies retain
  `allow_implicit_invocation: false`; no official skill was modified to enable
  implicit invocation. The 27 skills contain 79 source-matched files.
- Not run: product tests, browser/runtime acceptance, a full feature-development
  pilot, or live voice interaction. This is developer configuration and docs;
  those checks are not represented as passes.
- No application deployment, data migration, remote issue/PR publication or Git
  commit was performed as part of setup.
