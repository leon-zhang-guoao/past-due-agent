# 04: Bind a known Paperless document version to a Session

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 03-manage-paperless-connection
Spec: ../spec.md

## What to build

An authorized SDK or Console user can attach a known Paperless document and concrete file version as a read-only Session input. The Agent sees a normal file in its sandbox while Paperless remains the durable source and OMA records the source provenance.

## Acceptance criteria

- [x] The user can specify a connection, root document ID, concrete version and original/archive choice through a typed Session resource contract. OMA resolves actual filename, MIME, size and checksum and shows the mounted path and provenance.
- [x] A real external worker Session reads the selected document's original bytes; an Office original is not silently replaced by an archive PDF. Materialized OMA bytes have a bounded temporary lifecycle rather than an untracked permanent Files copy.
- [x] Binding requires the caller's OMA Resource Access and an authorized connection; an unbound Paperless ID, wrong tenant, private resource, disallowed API Key, missing Paperless permission or disabled connection cannot be read by the Agent.
- [x] Resume/recovery uses the pinned version and checksum or produces an explicit failure. Source deletion, changed bytes, missing version and credential revocation never silently switch to latest or another file.
- [x] Historical Agent versions, Sessions without the new resource, ordinary Files/Memory bindings and platform-owned or scheduled Session creators continue to work. Dossier's existing SDK Session create/use pattern remains compatible.
- [x] REST, SDK and Console behavior match at the Node HTTP boundary; any SDK change has a changeset and Builder MCP impact is recorded.

## Verification

Drive SDK → real Node Session route/service → real external sandbox worker → isolated Paperless instance and compare mounted bytes with the pinned source checksum. Cover accepted and rejected bindings through production-relevant authorization, then neighboring Files, Memory, scheduled/internal and legacy Session paths. UI-only mocks and route capture do not establish the runtime flow.

## Comments

### 2026-11-02 implementation and impact audit

Candidate: `codex/paperless-document-04` source commit `d61fbda`, merged with integration baseline `cdc2b08` before handoff. No deployment or data migration. Node only; Cloudflare parity is outside this effort's on-premise scope.

The public Session resource is `paperless_document` with `connection_id`, integer `document_id` and `version_id`, and `variant: original | archive`. The Node resolver fetches `/api/documents/{id}/` and versioned `/metadata/` with API v10, checks the connection allowlist, current credential and source metadata, and persists filename, MIME, size, SHA-256, bound principal and logical mount path. The mounter fetches `download/?version={id}&original=true` for an original (without the JSON Accept header) or the archive variant, verifies size and SHA-256, refreshes the sandbox copy each turn and marks it mode `0444`. It creates no OMA File or permanent blob; the copy follows sandbox/Session cleanup. The **4 MiB first-slice limit** matches the existing external worker batch-write bound; larger Paperless documents receive an explicit 422 at binding. Many real PDFs will exceed this limit. Raising it needs a separately verified bounded chunk/stream transfer rather than the current whole-file operation. Missing or changed sources fail closed.

| Impact path | Decision and evidence |
| --- | --- |
| Console / REST / SDK | Session Detail offers known-ID binding and provenance. `POST /v1/sessions` and `POST /v1/sessions/:id/resources` resolve the same typed input; `GET /resources` exposes the pinned metadata. SDK `sessions.create`, `sessions.resources.add/list/retrieve` map directly. New generated `SessionResource` fields and `SessionResourceInput` ship with a minor SDK changeset. Existing SDK create shape is unchanged when `resources` omits this type. |
| Platform-owned Agents / document extraction | Internal diagnostic, requirement extraction and document builder Session creators still use their File path; no mandatory field or validation was added to their inputs. Their neighboring tests passed. |
| Package publication/testing | No Package schema or publication behavior changed. Agent Package and SDK Package/Eval contract tests passed. |
| Scheduled/background | Schedule-created Sessions omit this optional resource unless explicitly supplied; scheduling route tests passed. Runtime rechecks each bound source on subsequent turns and sandbox restoration. |
| Integrations / evaluations | Paperless connection + Vault authority is checked on bind and mount. Existing MCP integrations and Evaluation bindings are unchanged; evaluation sandbox tests passed. |
| Delegation | No Paperless token enters Agent configuration, events or sandbox. A delegated Agent gains no unbound document or connection authority; only the Session's pinned resource is mounted. |
| Local runtime / historical data | Local runtime bridge tests passed. Existing File and Memory resources and Sessions without `paperless_document` retain their path; no historical Agent version or snapshot migration. |

REST/SDK review: resource input, response provenance, variant and errors are represented in public SDK types and methods. A bad or missing version and disallowed connection produce HTTP 422; Resource Access denial produces 403. `resources.update` refuses a pinned Paperless resource so callers remove and rebind instead of changing its version in place. The SDK's generated wire types check passed. Builder MCP decision: **no tool change**. This is Session input binding, not Builder Agent configuration/publication; a future Agent-level Paperless policy would require reassessment.

### 2026-11-02 verification

- Local fixture: Paperless-ngx 3.4.1 at `127.0.0.1:18000`, document root/version `2/2`. Its original is 593 bytes with SHA-256 `f92f9f17eb3edf06e8ec1991935dee94a7f9d8ecaf49805956f06d75ca2908ba`; its archive is 8,361 bytes with a different hash. `?version=2&original=true` returned the original; the same version without `original=true` returned the archive. Metadata with `version=999` returned 404. No token was logged or committed.
- Full local acceptance entry point: typed public SDK with an Admin API Key → auth-enabled main-node HTTP on `127.0.0.1:18794` → real SessionService and Paperless connection/Vault → actual `sandbox-worker` and OpenSandbox → Session `POST /exec` running `sha256sum` and `stat -c %a`. Isolated SQLite state lived under `/private/tmp/oma-paperless-04-*` and was stopped after the run. Session `sess-63a2okvhqqvwcpor` mounted `/sandbox/session/resources/paperless/paperless_62c526e9-7b22-4e1b-981a-842ed24d7abb/2/2/original/sample.pdf`; sandbox SHA matched the original and mode was `444`. A second Admin API Key not on the connection allowlist got 422. Member and Operator API Keys could not create against the private Agent (403). Local OpenSandbox `useServerProxy=true` returned command 503; `OPENSANDBOX_USE_SERVER_PROXY=false` worked for this macOS setup. This is a local observation, not a deployment default.
- `pnpm exec vitest run --config apps/main-node/vitest.config.ts` on Paperless, SDK Session, file mounter, Resource Access, tenant isolation and internal document Agent paths: 8 files, 168 passed, 1 skipped. Scheduled, Package, Evaluation, Memory and local runtime neighbor set: 6 files, 27 passed. Focused refresh/revocation set: 3 files, 22 passed. These cover unauthorized principal/tenant, disabled connection, revoked credential, missing version, source deletion, modified bytes, original Office MIME/filename, archive variant, and existing Session behavior.
- `pnpm --filter @open-managed-agents/main-node typecheck`, `pnpm --filter managed-agents-console typecheck`, `pnpm --filter @openma/sdk test` (wire types, build, type tests, contracts, Node tests), `pnpm exec vitest run src/pages/SessionDetail.provisioning.test.tsx` from `apps/console` (8 passed), and `git diff --check` passed.
- After merging integration `cdc2b08`, main-node typecheck and SDK full test passed again (29 SDK contract tests). The integrated Paperless, Session output, file mounter, Resource Access and tenant-isolation set passed: 7 files, 173 passed, 1 skipped.
- Full Console suite was 211 passed / 1 failed in an unrelated pre-existing credential payload expectation (`credential-update.test.ts` expects no `public_headers: []`). A PostgreSQL variant of the local stack reached signup but `POST /v1/environments` returned 500 `Invalid time value` from `sql-environment-repo.ts:268`; the SQLite full-stack run passed. These checks are not reported as passes. A live Office ingestion fixture was unavailable because the isolated Paperless setup has no Tika/Gotenberg; the Office original choice is covered by the source service/mounter regression and the live original/archive byte distinction. Enterprise DEV/UAT, deployment and migration were not performed.

