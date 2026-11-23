# docs/archive/

Historical planning, analysis, result snapshots and superseded PR-time docs.
An archive location is not a new product decision: retain each document's own
date/status and verify current behavior in code and current guides.

| File | Why archived | Live replacement |
|---|---|---|
| `linear-integration-design.md` | Brainstorm output, pre-implementation. Detail diverged once code landed. | [`docs/linear-integration-current.md`](../linear-integration-current.md) |
| `linear-integration-plan.md` | Step-by-step implementation plan. Implementation is shipped. | [`docs/linear-integration-current.md`](../linear-integration-current.md) |
| `multica-cloud-executor-pr.md` | PR-time write-up. PR is merged. | git log on the relevant PR |
| [Legacy ADR-012 proposal](legacy-planning/ADR-012-cma-only-pluggable-harness-fork-openma.md) | Earlier TDS/CMA fork proposal relocated from the root; original `Proposed` status retained. | Root `CONTEXT.md`, current code and accepted ADRs. |
| [July attachment analysis](2026-07/analysis-attachments.md) | Dated Console/API investigation from 2026-07-02. | Inspect current Console and main-node behavior. |
| [July phase summary](2026-07/work-summary-phase4.md) | Session progress snapshot from 2026-07-02; historical check results are not current verification. | Current specs, code and verification evidence. |
| [July eval-smoke results](eval-smoke/2026-07-26/) | Two original JSON reports preserved byte-for-byte, including their failed outcomes. | Run `scripts/eval-smoke/run.mjs` against an authorized target for fresh evidence. |

Use archive links for provenance, not as evidence of current implementation or
acceptance. When a live counterpart exists, read it as well; where they disagree,
current code, `CONTEXT.md` and accepted decisions take precedence.
