# OMA internal documentation

Start with [CONTEXT.md](../CONTEXT.md) for current terminology and execution
boundaries, then read the documents relevant to the work. OMA's default execution
target is on-premise `main-node`. A design proposal, dated analysis or successful
past check is not evidence of the current implementation or deployed state.

## Find your next document

| Need | Entry points |
| --- | --- |
| Navigate the repository or place a file | [Repository layout](repository-layout.md) |
| Develop with Codex and Matt's skills | [Engineering guides](agents/README.md) |
| Understand architecture | [Architecture](architecture.md), [architecture overview](architecture-overview.md), and [accepted ADRs](adr/) alongside current `CONTEXT.md` |
| Run on-premise OMA | [Self-hosting](self-host.md), [Linux sandbox runbook](async-sandbox-linux-runbook.md), [deployment bundle](../deploy/pilot-beta/README.md) |
| Configure Paperless document input and output | [Paperless integration](paperless-integration.md) |
| Work on Console | [Console development loop](console-dev-loop.md) |
| Review security / access | [Security controls](security-controls.md), [workspace rollout](workspace-access-rollout.md), [workspace verification](workspace-access-verification.md) |
| Review current requirements / plans | [Requirements](requirements/), [TDS implementation plan](plans/tds-managed-agents.md), [deferred scope](TBD.md) |
| Inspect event-log design history | [Dual-table design](design/event-log/dual-table-design.md), [ordering memo](design/event-log/ordering-design.md); retain their stated scope/status |
| Read product discussion material | [Agent governance](discussions/agent-governance.md), [HTML version](discussions/agent-governance.html) |
| Find research / diagnostics | [Research](research/), [diagnostic records](diagnostics/), [Chinese-language notes](zh-CN/) |
| Check harness model capability budgets | [Harness model capabilities](diagnostics/harness-model-capabilities.md) |
| Consult historical records | [Archive index](archive/README.md) |
| Open the existing security PDF | [Security-controls export](exports/oma-security-controls.pdf); preserved as-is, not regenerated or checked against the current Markdown |

## Documentation surfaces

- `docs/` holds engineering references, operational guides, requirements,
  investigations, discussions and archives.
- `apps/docs/` is the user-facing Astro documentation site.
- `docs/ask-oma-knowledge/` is an OMA knowledge/skill bundle; its directory is a
  product input rather than a place for general developer notes.
- `.scratch/<effort>/` holds versionable engineering specs, tickets, checkpoints
  and acceptance evidence. See the [local tracker contract](agents/issue-tracker.md).
- `artifacts/` holds generated run output, including ignored eval-smoke reports.
  Curated historical evidence belongs in the archive with its date and context.

Existing topic documents keep their current paths unless the relevant work
requires a move. Use the index to find them; update inbound and outbound links
when reorganizing a document.
