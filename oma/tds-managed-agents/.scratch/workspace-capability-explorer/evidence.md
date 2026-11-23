# Workspace capability explorer implementation evidence

## Integrated scope and impact matrix

| Path | Impact | Evidence / rationale |
| --- | --- | --- |
| Console / API | Explore page composes existing Agent, Skill, MCP directory, Environment, Ask OMA, resource usage, and session example endpoints. Workspace Settings index now renders the existing readiness/preflight flow for managers. | No API route or response contract changed in these tickets. Dashboard and Settings home tests plus Console typecheck cover affected UI paths. |
| Platform-owned Agents / document extraction | No impact. | No agent configuration or session creation producer changed beyond the existing Explore create-session path. |
| Package publication/testing | SDK adds typed resource-usage and session-example methods; patch changesets added. | Full SDK package checks passed on ticket 03/04 branches, including README and type contracts. |
| Scheduled/background work | No impact. | No scheduler, cron, refresh job, or background processing added. Counts are queried on page load using existing API behavior. |
| Integrations / Builder MCP | No tool change. | New analytics endpoints serve Explore discovery/usage, not Builder configuration, validation, publication, or maintenance tasks. Agent recommendations reuse the existing Builder flow. |
| Evaluations / delegation | No impact. | No evaluation, callable-agent, or delegation contracts changed. |
| Local runtimes | No impact. | Existing local runtime/session behavior is untouched; Explore respects existing local-agent handling and resource permissions. |
| Historical configuration / recovery / retention | No impact. | Agent snapshots, Session event logs, storage schema, and retention behavior are unchanged. Analytics and examples read existing Session records. |

## Verification record

- Ticket 01: Console typecheck, focused Dashboard tests, SessionsList create-title tests, and diff check passed. Broad Console suite had unrelated existing failures; see ticket comments.
- Ticket 02: Dashboard recommendation tests and Console typecheck passed. Main-node listener verification was blocked by loopback `listen EPERM`; broad Console suite had unrelated existing failures.
- Ticket 03: Main-node focused resource-usage route tests and typecheck, Console Dashboard checks/typecheck, and full SDK suite passed. The real Node HTTP SDK check hung; broad Console and full main-node suites had unrelated/environment-blocked failures. Builder MCP decision: no tool change.
- Ticket 04: Main-node route privacy/access tests (5), Dashboard tests (8), main-node typecheck, Console typecheck, SDK checks, and diff check passed. Route tests use the mounted Hono app with production `NodeResourceAccess` and SQLite; a live Node listener/browser check remains unrun. Builder MCP decision: no tool change.
- Ticket 05: Focused Dashboard and Workspace Settings home tests passed (9 total); Console typecheck and `git diff --check` passed. Full Console suite was also run and reports 9 failures / 265 passes across unrelated credential, agent-version, Paperless, and Session attachment tests. Browser viewport verification was not available in this run.

No deployment or data migration occurred.

## Integrated revision

- Integration merge: `5807a71`; merged tree hash `9986ccf39f4dede391171c36907273bbbe2832e0` (same as the tested ticket worktree tree at merge time).
- Ticket 01 and 02 UI acceptance evidence is complete in focused Console interaction tests; their execution states are done.
- Tickets 03 and 04 remain in progress because repository policy requires SDK calls against the actual Node HTTP route, which was not established. The focused route tests and SDK package checks pass but do not replace that boundary check.
- Ticket 05 remains in progress because a real browser viewport and keyboard/screen-reader pass was not performed. Component behavior and type checks pass.
- Attempting to run pnpm from the integration checkout was blocked by sandbox `EPERM` creating its workspace temp file; the exact merged source tree had already passed the focused checks in the authorized ticket worktree.

## Desktop Explore UX refinement

- Ticket 06 is implemented on the feature branch. Ask OMA is the single task-discovery action; task filters and concise Agent cards now follow it immediately. Direct Agent search sits with the catalog, configuration details are collapsed, and the list shows six cards before “Show all”.
- Ask OMA Activities now opens a right-side dialog drawer in Explore. Its history UI is reused, the unrelated “Ask about OMA” composer is hidden in embedded mode, keyboard Escape closes the drawer, and the `/ask-oma` route remains available for direct links. Advanced sidebar entry removed.
- Admin usage is shown as per-measure horizontal rankings, with exact counts, metric units, sample sizes for observed calls, and Skill bindings distinctly labeled. Large-screen content width increased to `max-w-7xl`.
- Impact is Console-only; no REST, SDK, storage, Session, or Builder MCP contract changed.
- Verification: Dashboard and Workspace Settings focused tests passed (10/10), Console typecheck passed, and `git diff --check` passed. Desktop browser visual verification remains best done after deployment; the change is desktop-only per product scope.

## Activities drawer correction

- Ticket 07 overrides the shared Dialog's `sm:max-w-sm` with an 80vw desktop drawer capped at 80rem. This restores adequate room for the activity filter column and transcript panel.
- Replaced default muted/destructive surfaces, generic borders, and row selection colors in Ask OMA Activities with OMA `bg-bg`, `bg-bg-surface`, `border-border`, `text-fg`, `brand`, and `danger` tokens. The public standalone Activities route uses the same palette.
- Verification: Dashboard + Workspace Settings tests 10/10, Console typecheck, and `git diff --check` passed. No API or SDK contract changed.
