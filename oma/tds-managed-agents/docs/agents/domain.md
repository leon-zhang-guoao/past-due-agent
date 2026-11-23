# OMA domain documentation

## Project override for upstream glossary conventions

OMA uses the existing root `CONTEXT.md` as its shared domain vocabulary and
execution-boundary document, with `docs/adr/` for architectural decisions.
This is a deliberate project override for Matt skills that name `GLOSSARY.md`.
Read and update `CONTEXT.md` for those operations. Do not rename it or create
`GLOSSARY.md`, `GLOSSARY-MAP.md`, or per-package context files during routine work.
The monorepo structure alone is not a reason to split the shared domain model.

Before exploration, read root `AGENTS.md`, `CONTEXT.md`, relevant ADRs and any
applicable nested instructions. Use the defined terms, including the distinction
between Agent Sessions, Evaluation Runs, Deployment Verification Runs and
Workflow Runs. Flag a conflict with an existing ADR and explain the tradeoff.

Keep new terminology concise and follow the established definition / `Avoid`
style. Preserve existing operational boundaries. Put feature requirements in
the effort spec, task progress in the tracker, and substantial new architectural
decisions in an ADR; do not turn `CONTEXT.md` into a progress log.

## Execution scope

The default product target is on-premise `apps/main-node`, its execution plane,
and the sandbox worker. Trace shared contracts through every relevant producer
and consumer, including platform-owned/internal callers. Cloudflare `apps/main`
may be a reference; parity work requires an explicit request.

Developer Codex skills are distinct from OMA-managed skill definitions and
per-session skill runtimes. Updating this plugin does not publish an OMA skill,
update an Agent version, or mutate existing Session snapshots.
