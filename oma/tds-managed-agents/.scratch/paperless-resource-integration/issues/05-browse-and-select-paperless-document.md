# 05: Browse and select Paperless documents for a Session

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 04-bind-paperless-document-to-session
Spec: ../spec.md

## What to build

A Workspace user can search the documents available through an authorized Paperless connection, inspect version and file details, and select the intended document for a Session without knowing its numeric ID in advance.

## Acceptance criteria

- [x] Console provides paginated search/list, clear empty/error states and document details needed to choose the root document, concrete version and original/archive variant; selection creates the same binding verified in ticket 04.
- [x] Typed SDK search and detail methods expose actual Paperless response semantics, including pagination, and do not treat search results as a grant to bind or download.
- [x] Results respect the approved connection scope and Paperless identity; OMA does not claim per-user Paperless ACL parity when using a service identity. Wrong Workspace, private connection, disabled connection and revoked authority are rejected or hidden appropriately.
- [x] A selected document mounts with the same pinned version and checksum displayed before submission, or the user sees a specific conflict if the source changed during selection.
- [x] Console, SDK and actual Node route/service tests cover search, pagination, selection, permission negatives and Paperless outages. REST/SDK and Builder MCP impact are recorded together; existing MCP catalog discovery remains independent of document access.

## Verification

Exercise browsing and selection against real Node HTTP routes and an isolated Paperless instance, then open a real external-worker Session and confirm the selected bytes. Use deterministic fixtures for search edge cases, but keep OMA authorization and service validation real. Verify Console behavior and typed SDK consumers.

## Comments


### 2026-11-02 implementation and impact audit

Candidate: `codex/paperless-browse-05` at `aa34c85` plus the final evidence commit. Ticket 05 merged integration through `25e16c0`, preserving ticket 07's separate MCP `search`/`metadata` service contract. Browser REST uses `browse`/`detail`; the MCP facade retains its narrow `search` method. No deployment or data migration occurred.

The Console Session Detail picker lists only connections available to the current principal, searches paginated Paperless results, displays each concrete version's original/archive filename, MIME, size and SHA-256, and submits the displayed checksum as `expected_checksum` with the Session binding. The Node resolver returns HTTP 409 when that checksum no longer matches current Paperless metadata. Search results alone never create a Session resource. The service uses the connection's server-side credential and approved allowlist; the UI names this shared identity and does not imply individual Paperless ACLs.

| Impact path | Decision |
| --- | --- |
| Console / REST / SDK | `GET /v1/paperless-connections/:id/documents` maps to typed `searchDocuments`, with `page`, `page_size`, `text`, `title_search`, `query` and `{count,next_page,previous_page,results}`. `GET /:id/documents/:documentId?version=` maps to `retrieveDocument`, including selectable original/archive details. `SessionResourceInput.expected_checksum` is optional for existing consumers; new selection uses it. Node returns 400 for malformed pagination/version, 403 for unavailable authority, 404 for missing version, 502 for upstream failure and 409 for changed source on bind. A minor SDK changeset is included. |
| Platform-owned Agents / extraction | These internal Session creators do not browse or supply `expected_checksum`; the field remains optional. Their existing File path and synthetic records are unchanged. |
| Package publication / testing | Agent Package schema and tests do not create Paperless browse references. SDK wire-type freshness, build, type tests and contracts passed. |
| Scheduled / background / evaluations / delegation | Existing Session snapshots and scheduled/evaluation creators need no new field. They cannot gain a binding from search results; binding still checks the caller and the connection. Delegated MCP search remains the ticket 07 path with its own tool policy. |
| Integrations / local runtime / historical data | Paperless API v10 response and credential are checked server-side; local Session resources without Paperless retain existing behavior. The new precondition is optional, so old SDK callers and snapshots remain valid. No retention or deletion contract changed. |

REST/SDK consistency: paths, input parameters, pagination, response fields, 409 precondition and existing Session resource methods are represented in `packages/sdk`. Browse returns sanitized page numbers rather than upstream URLs. Builder MCP decision: **no tool change for ticket 05**. Browsing and Session binding are runtime resource tasks, outside Builder's Agent configuration responsibility. Ticket 07 separately adds scoped Agent MCP search/metadata tools; its catalog and tool permissions do not authorize this REST browse or a binary mount.

### 2026-11-02 verification evidence

- **Integrated acceptance:** `PAPERLESS_TEST_TOKEN_FILE=/private/tmp/oma-paperless-it/token PAPERLESS_TEST_ORIGIN=http://127.0.0.1:18000 OMA_PAPERLESS_TEST_TOKEN_FILE=/private/tmp/oma-paperless-it/token OPENSANDBOX_TEST_API_KEY_FILE=/private/tmp/oma-opensandbox-it/api_key pnpm exec vitest run --config vitest.config.ts test/paperless-browse-live.test.ts test/paperless-connections-route.test.ts test/paperless-document.test.ts test/paperless-mcp-live.test.ts test/paperless-mcp.test.ts test/sdk-session-contract.test.ts` from `apps/main-node`: **6 files, 25 tests passed** at `aa34c85` plus the live-fixture assertion adjustment. The new live test calls typed SDK browse/detail through an actual listening Node HTTP route, chooses a returned version, binds through the typed SDK Session resource route, then mounts via `NodeSessionFileMounter` → `RemoteSandboxProvider` work queue → real `OpenSandboxSessionRunner`/official OpenSandbox SDK. `sha256sum` inside the external sandbox equals both the detail checksum displayed before selection and the persisted bound checksum; downloading the pinned Paperless original in the service yields the same digest. The isolated Paperless instance is 3.4.1 on `127.0.0.1:18000`; OpenSandbox is on `127.0.0.1:18080`. The test destroys its sandbox. No credentials are logged or committed.
- **Authorization and error negatives at Node/SDK boundary:** the live flow rejects stale `expected_checksum` with 409 and wrong-Workspace/unrelated principal browsing with 403. The route/service tests reject connection restricted to another principal, disabled connection, revoked credential, upstream Paperless 403 and 503, malformed version, and changed source; they verify pagination and detail against both deterministic and live Paperless responses. Search is never treated as a bind grant. The live fixture grew from two to three matching documents during this effort; the test now checks real next/previous semantics without assuming total library size or ordering.
- **Console:** `pnpm exec vitest run src/pages/session-detail/PaperlessDocumentPicker.test.tsx src/pages/agents/AgentFormDialog.business-mode.test.tsx` from `apps/console`: **2 files, 40 passed** after integration. The picker checks pagination, selected checksum submission, empty results, upstream error and 409 conflict. `pnpm --filter managed-agents-console typecheck` passed. This is component/HTTP-mock verification; an interactive browser UAT was not run.
- **SDK and types:** `pnpm --filter @openma/sdk test` passed generated wire-type freshness, SDK build/type tests, 29 contract tests and 11 Node consumer tests. `pnpm --filter @open-managed-agents/main-node typecheck` and `pnpm --filter @open-managed-agents/sandbox-worker typecheck` passed. `git diff --check` passed before commits.
- **Unresolved broader check:** `pnpm run typecheck:node` failed in unchanged `packages/sandbox/src/orchestrator.test.ts:9`: its `SandboxExecutor` test double lacks `exec`, `readFile` and `writeFile`. The script stopped at that package, so it is not reported as a broad pass. The independently relevant main-node and sandbox-worker type checks passed. No production/UAT deployment or migration was attempted.

### 2026-11-02 integration worktree recheck

Merged `codex/paperless-browse-05` by fast forward into `codex/paperless-resource-integration` at `f3444db`. On that integrated revision, with the isolated Paperless and OpenSandbox services available, the six focused main-node suites (including `paperless-browse-live` and the ticket 07 MCP suites) passed: 25 tests. The Console Paperless picker plus adjacent Agent form suites passed: 41 tests. `pnpm --filter @openma/sdk test` passed wire-type freshness, build, type tests, 29 contract tests and 11 Node consumer tests. Main-node and Console typechecks passed. `git diff --check` and `git status --short` showed no changes after verification. This is local integration evidence; deployment, migration and interactive browser UAT were not performed.
