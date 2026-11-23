# 06: Publish a selected Session artifact to Paperless

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01-collect-one-binary-session-output, 03-manage-paperless-connection
Spec: ../spec.md

## What to build

An authorized user can select a complete OMA Session artifact, provide supported document metadata and publish it to a Paperless connection. OMA reports the asynchronous consumption result and links the durable document without conflating it with OMA's temporary staging.

## Acceptance criteria

- [x] Console and typed SDK can publish only a complete artifact ID owned or usable by the caller, not an arbitrary sandbox path, partial transfer, expired artifact or another Session's output.
- [x] OMA uploads the original binary with supported title, tags, document type and custom-field values, records the Paperless task UUID, and reports pending until the task reaches a terminal state with a document ID.
- [x] A successful publication records a usable Paperless document reference and verifies downloaded original bytes against the collected artifact checksum. Creating a new document and adding a file version are unambiguous operations.
- [x] A failed task, credential failure, unsupported file type, Paperless outage or lost task visibility is shown accurately. Timeout after possible acceptance enters a reconciliation state; retry cannot silently create a duplicate document.
- [x] OMA staging retention and Session deletion do not delete the published Paperless document. Failed publication retains only a bounded retry window and cleans up expired staging.
- [x] Authorization, audit and error responses are verified through real Node HTTP/service validation and typed SDK methods. The public REST/SDK contract, changeset and Builder MCP impact decision are included.

## Verification

Use SDK → real Node HTTP/service → complete external-worker artifact → isolated Paperless instance. Observe Console progress, poll the real Paperless task and compare downloaded bytes. Exercise authorization and uncertainty/failure cases with deterministic upstream fault injection, then record an end-to-end UAT result. Ticket 02 and 04 may progress independently; closing the parent spec still requires their integrated acceptance.

## Comments

### Implementation and contract decision (2026-11-02)

Candidate: `codex/paperless-publish-06`, starting at integration `7fe9a94`, merged with integration `24e1a61` before final verification. Node adds a create-only publication record keyed by tenant, Session, complete artifact, connection and operation. The Session route's visibility and write guards apply before upload; the publication service independently checks current connection health, principal allowlist, approved origin, active Vault credential and the complete artifact's SHA-256. An accepted Paperless upload records its task UUID as `pending`, not as a document ID. Polling the v10 task's lowercase `success` and `result_data.document_id` downloads `?original=true` and compares SHA-256 before reporting `succeeded`. `failure`/`revoked`, a known upload rejection, missing task visibility, lost credentials, an uncertain POST/5xx and a mismatched downloaded original have distinct durable statuses. A unique SQL row is inserted as `reconciling` before POST; repeated requests cannot silently create another document, and a known failed retry uses an atomic state claim. `mode: "create"` is required; the version-upload operation is explicitly refused.

REST/SDK map: `POST /v1/sessions/:id/outputs/publications` ↔ `sessions.outputs.publish(id, input)` (202 publication with task ID/status); `GET /v1/sessions/:id/outputs/publications` ↔ `sessions.outputs.listPublications(id)` (`{data}`); `GET /v1/sessions/:id/outputs/publications/:publicationId` ↔ `sessions.outputs.retrievePublication(id, publicationId)` (current/polled publication). The SDK types include title, repeated tag IDs, document type ID, Paperless's custom-field ID-to-value object, `mode: "create"` and explicit `retry`. Invalid mode/schema returns 400, missing/expired or conflicting artifact returns 409, unauthorized Session or connection returns 403, absent Session 404, and an uncertain upload returns 202 `reconciling`. SDK README documents usage; `.changeset/paperless-artifact-publication.md` carries the required public package bump. **Builder MCP decision: no tool change.** Publishing a Session's completed output is an operator/runtime action, outside Builder's Agent configuration and publication responsibility. Ticket 07's Paperless MCP search/metadata tools do not gain binary publication authority.

| Impact path | Decision |
| --- | --- |
| Console, Node REST, SDK | Complete artifacts can be selected, metadata entered and publication status/task/document link displayed. Typed methods match the Node route; pending is polled and an uncertain known task can be checked again. |
| Platform-owned Agents and document extraction | No Agent/Session creation, snapshot, extraction or source-resource contract changed; publication requires an explicit authenticated Session route call. |
| Package publication/testing | No automatic publication from Package test Sessions. SDK change has a changeset; existing Package runtime contracts remain. |
| Scheduled/background work, evaluations and delegation | No scheduled or delegated publish action added; task status changes only on explicit retrieve, so no background task or Agent tool inherits document write authority. |
| Integrations and local runtimes | Paperless is a server-side destination; Vault credential never reaches the sandbox. Local mounted outputs and other MCP integrations retain their contracts. External worker collection supplies only a complete artifact ID. |
| Historical versions, missing fields, retention/deletion | Existing Agent versions and Session snapshots need no migration. Omitted metadata uses Paperless defaults. Incomplete/expired or cross-Session artifacts are refused. Staging expires under its existing 24-hour artifact policy; its physical cleanup is ticket 02. Publication records are separate from Paperless storage, and removing staging does not delete the Paperless document. |
| Cloudflare host | Excluded by the agreed on-premise main-node scope in `CONTEXT.md`. |

### Verification evidence

- Deterministic boundary: `apps/main-node/test/sdk-session-contract.test.ts` calls typed SDK methods through the actual Hono Session routes and real SQLite `PaperlessPublicationService`. It checks multipart original bytes and metadata, pending/task UUID, lowercase success + `result_data.document_id`, original checksum, list/idempotency, mode refusal, missing/cross-Session artifact, Session write denial, credential loss, upload 503 uncertainty/no duplicate retry, 415 rejection, task failure/lost visibility/recovery and integrity failure. After the `24e1a61` merge, focused Node tests across SDK Session, artifact worker, connection and document files: **20 passed, 2 optional live cases skipped**. SDK's complete `pnpm --filter @openma/sdk test` passed wire-type freshness, build, type tests, 31 contract tests (1 optional live skipped) and 11 built-package tests.
- Live isolated acceptance, `OMA_TEST_REAL_PAPERLESS=1 pnpm exec vitest run --config vitest.config.ts test/sdk-session-contract.test.ts -t 'collects from official OpenSandbox'`: **1 passed** in 7.20s. A private fixture token and OpenSandbox API key were read from local 0600 files and never logged or committed. Typed SDK calls crossed a real Node HTTP listener using the production `createAuthMiddleware`, Session authorization guard and real SQLite publication store. An invalid API key returned 401. The official `OpenSandboxSdkClient` created a `python:3.12-slim` Docker sandbox on the local official server; `OpenSandboxSessionRunner` transferred a PDF from `/sandbox/outputs` through authenticated worker HTTP chunk routes into a complete, checksum-verified Node artifact. SDK collect/list/download and publish then reached isolated Paperless-ngx **3.4.1** at `127.0.0.1:18000`. The `POST /api/documents/post_document/` returned a task UUID; v10 `GET /api/tasks/` reached lowercase `success` with `result_data.document_id`; the published original download matched the independently computed sandbox/staging SHA-256. One recorded result: task `ae4e0114-8487-4901-a8cf-d14cd9400356`, document 6, 649 original bytes, SHA-256 `cae0453b0916631fda78a9227ad9793593720051dc8487d523c463eb27447981`. A separate read after test staging cleanup confirmed document 6 and its original remained in Paperless. This is local isolated acceptance, not enterprise DEV/UAT.
- Console `Panels.test.tsx` renders the real Session outputs panel, selects a complete artifact, submits create metadata and shows the pending Paperless task: **2 passed** including existing collect/download behavior. After integration merge, the panel plus neighboring Paperless picker tests were **4 passed**. Console and main-node typechecks passed; `git diff --check` passed. The live acceptance was rerun successfully after the merge (**1 passed**, 7.02s). A live Chrome Console observation against the local instance was **not run**; the component test mocks API responses, while the SDK/Node/worker/Paperless path above is live. Full monorepo suites were not rerun; ticket 01 records unrelated baseline failures.
- No deployment, push, existing data migration or enterprise Paperless publication occurred. Local acceptance created isolated Paperless test documents; the latest result remains in that local instance for inspection.


### Merger checkpoint (2026-11-02)

Reviewed implementation candidate `d4425b8` and preserved the evidence edits from the previous implementer. Resumed focused run: `pnpm exec vitest run --config vitest.config.ts test/sdk-session-contract.test.ts test/session-artifact-worker-contract.test.ts test/paperless-connection.test.ts test/paperless-document.test.ts` in `apps/main-node`: **3 files passed, 18 tests passed, 1 optional live skipped**. The singular `paperless-connection.test.ts` filter matches no file; the actual connection suite is `paperless-connections-route.test.ts` and is included in the integrated rerun below. The initial sandboxed attempt could not write Vitest temporary configuration in this sibling worktree; the authorized rerun passed.

**Acceptance remains open:** the live fixture uses production authentication middleware but supplies its own API-key resolver, Session authorization callback, connection health and credential/vault fixture. It does not boot `apps/main-node/src/index.ts` or verify the full production Resource Access wiring. A full auth-enabled main-node process plus external worker plus live Chrome Console publication flow remains required, alongside integrated ticket 02 staging cleanup/Session deletion coverage. Publication rows preserve tenant, Session, initiating principal type/ID, immutable content hash and metadata, task/document IDs, status and timestamps as audit provenance; a separate mutation/event audit trail is not implemented or verified. Broader authorization negatives (independent API-key role, unrelated principal, tenant and private-resource boundaries) still require integrated production-wiring evidence. These gaps are not passes, and this merge does not close ticket 06 or the parent spec. No push, deployment or data migration is authorized or performed.

### Integrated merger verification

Merged into `codex/paperless-resource-integration` as `6d7cb9e` (implementation/evidence tip `e11487e`). On that integrated candidate:

- `pnpm exec vitest run --config vitest.config.ts test/sdk-session-contract.test.ts test/session-artifact-worker-contract.test.ts test/paperless-connections-route.test.ts test/paperless-document.test.ts` from `apps/main-node`: **4 files passed, 20 tests passed, 2 optional live skipped**.
- `pnpm --filter @openma/sdk test`: **passed**, including generated wire freshness, build, type tests, 31 contract tests (1 optional live skipped) and 11 built-package tests.
- Main-node and Console typechecks: **passed**. Direct `pnpm exec vitest run src/pages/session-detail/Panels.test.tsx src/pages/session-detail/PaperlessDocumentPicker.test.tsx` from Console: **2 files/4 tests passed**.
- The Console package wrapper with `test -- <paths>` ran its entire suite: **216 passed, 1 failed**. The unrelated `src/pages/credential-update.test.ts` expected payload omits the implementation's extra `public_headers: []`; ticket 06 changes neither that implementation nor that test. This broader result is not a pass.
- Live isolated rerun with `OMA_TEST_REAL_PAPERLESS=1` was **environment-blocked/failed**, not passed: `connect ECONNREFUSED 127.0.0.1:18080` when the official SDK attempted OpenSandbox creation. Paperless source retrieval succeeded before that connection attempt. Earlier successful live evidence above applies to the implementation branch; it is not a successful rerun of the merged candidate. No local server configuration was changed.
- `git diff --check` passed; integration was clean before recording this evidence. Ticket remains `Execution: in-progress` with acceptance gaps above. No push/deployment/data migration occurred.

### Review corrections (2026-11-03)

See [integrated evidence](../evidence.md#review-corrections-2026-11-03): missing-task uncertain uploads can reconcile via persisted unique attempt filename and actual API v10 tasks. Missing/ambiguous/legacy destination outcomes stay explicitly unresolved without retry. Positive task failure enables only explicit retry with a fresh marker; success still requires original SHA verification. Existing typed retrieve API and Console reconciliation cover null task IDs. A real accepted upload with its response discarded recovered successfully with exactly one POST. Shared origin/Vault credential validation is extracted while read/publication gates remain separate. REST/SDK/Builder MCP impact and schema compatibility are recorded in that evidence.

### Integrated local completion — 2026-11-03

Execution is done for the agreed isolated local implementation boundary. Full authenticated main-node process, separate external worker, real OpenSandbox/Paperless, live Console, retention/deletion, crash recovery and review corrections are recorded in [the integrated evidence](../evidence.md). Final code candidate: `2479c903`. Enterprise DEV/UAT and Azure AD OIDC remain separate unrun release gates; no deployment authority is implied.
