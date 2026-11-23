# Repository layout and file placement

## Root contract

The root holds project entry points and files discovered by tooling:

- `README.md`, `README.zh-CN.md`, `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`,
  `NOTICE`, `AGENTS.md` and `CONTEXT.md`.
- Package/workspace manifests and lockfiles, TypeScript/Drizzle/Vitest/Playwright
  configs, environment examples and root Compose entry points.
- Tool configuration such as `.gitignore`, `.dockerignore`, `.npmrc`,
  `.impeccable.md` and pnpm configuration.

Keep these paths stable when their tools, scripts, Docker build contexts or
operator commands depend on them. Config filenames are not clutter merely
because they are at the root. Locate new design notes, discussions, progress
reports and generated results in their owning directories below.

## Main directories

| Directory | Ownership and placement |
| --- | --- |
| `apps/` | Executable services and user interfaces. On-premise work starts with `main-node` and its worker/runtime wiring. |
| `packages/` | Shared libraries and publishable CLI/SDK packages. Preserve workspace/package boundaries when organizing files. |
| `deploy/` | Deployment/image assets and operator bundles; root Compose files remain entry points. |
| `scripts/` | Executable development, maintenance, diagnostics and verification commands, grouped by existing responsibility. |
| `test/` | Shared tests and fixtures; app/package-owned tests stay with their owner. |
| `skills/` | OMA product skills. Developer Codex plugins are installed separately. |
| `rl/` | Reinforcement-learning experiments and task definitions. |
| `docs/` | Internal documents; start at the [index](README.md). |
| `.scratch/` | Versionable engineering work records, as defined in [the tracker guide](agents/issue-tracker.md). |
| `artifacts/` | Generated local run output. Eval-smoke writes to `artifacts/eval-smoke/`; relevant paths are ignored. |

## Document placement

| Material | Location |
| --- | --- |
| Shared terminology and execution boundaries | Root `CONTEXT.md` |
| Architecture decision with an explicit status | `docs/adr/` |
| Design memo | `docs/design/<topic>/` or an existing owning topic document |
| Product requirements / cross-effort plan | Existing `docs/requirements/`, or `docs/plans/` |
| One engineering effort's spec and progress | `.scratch/<effort>/` |
| Research / diagnostic evidence | Existing `docs/research/` / `docs/diagnostics/` |
| Discussion material, including a standalone HTML version | `docs/discussions/` |
| Shared README artwork | `docs/assets/`; app-specific public assets stay in the app |
| A curated document export | `docs/exports/`; note its source/baseline and whether it was regenerated |
| Dated or superseded analysis and reports | `docs/archive/`, with context in its index |

Moving a document preserves its own status: a proposal remains a proposal.
Archive descriptions must distinguish a dated record from a known superseded
design. Preserve report outcomes and binary exports; verify fresh behavior
separately. Update the owning index rather than adding another root summary.

## Root cleanup map

These relocations retain the original material. Link edits only repair paths.

| Previous path | Current path |
| --- | --- |
| `ADR-012-cma-only-pluggable-harness-fork-openma.md` | [Legacy proposal](archive/legacy-planning/ADR-012-cma-only-pluggable-harness-fork-openma.md) |
| `ANALYSIS_ATTACHMENTS.md` | [July attachment analysis](archive/2026-07/analysis-attachments.md) |
| `WORK_SUMMARY_PHASE4.md` | [July phase summary](archive/2026-07/work-summary-phase4.md) |
| `DUAL_TABLE_DESIGN.md` | [Dual-table design](design/event-log/dual-table-design.md) |
| `ORDERING_DESIGN.md` | [Ordering design](design/event-log/ordering-design.md) |
| `IMPLEMENTATION-PLAN-TDS-MANAGED-AGENTS.md` | [TDS plan](plans/tds-managed-agents.md) |
| `oma-agent-governance-discussion-topics-revised.md` | [Governance discussion](discussions/agent-governance.md) |
| `oma-agent-governance-discussion-topics.html` | [Governance HTML](discussions/agent-governance.html) |
| `eval-smoke-2026-07-26T14-00-19.094Z.json` | [Original report](archive/eval-smoke/2026-07-26/eval-smoke-2026-07-26T14-00-19.094Z.json) |
| `eval-smoke-2026-07-26T14-26-15.768Z.json` | [Original report](archive/eval-smoke/2026-07-26/eval-smoke-2026-07-26T14-26-15.768Z.json) |
| `logo.svg` | [README logo](assets/logo.svg) |
| `output/pdf/oma-security-controls.pdf` | [Existing PDF export](exports/oma-security-controls.pdf) |

New eval-smoke results use the generated-artifact directory; the archive reports
above retain their original bytes. The empty top-level `output/` directory was
removed after relocating its existing PDF.
