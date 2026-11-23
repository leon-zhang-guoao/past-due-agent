# 07: Offer optional Paperless search tools to Agents

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 04-bind-paperless-document-to-session
Spec: ../spec.md

## What to build

An Agent owner can opt into narrow Paperless search and document-metadata tools, allowing a running Agent to discover suitable source documents while OMA keeps connection credentials, document binding and binary transfer under platform control. This is an optional later slice and does not block tickets 01–06.

## Acceptance criteria

- [x] A real, deployed Paperless MCP endpoint is discoverable before any built-in catalog entry advertises it; catalog presence is distinguished from configured Agent policy, credentials, actual authority and health.
- [x] An authorized Agent can search and inspect metadata within its configured connection scope. Tool allow/deny policy applies to the executing Agent, including delegated Agents, and no tool returns raw file bytes through a text response.
- [x] Search results do not grant Session binding or Paperless download rights. Any attach action passes the same Resource Access and pinned-version validation as ticket 04.
- [x] A connection or credential revocation, wrong Workspace, restricted tool and unavailable Paperless instance fail visibly without broadening access or leaking credentials.
- [x] Existing Airtable/Notion/custom MCP catalog and Agent bindings remain compatible. Node runtime discovery, actual tool calls, SDK/REST surfaces if changed, Builder MCP impact and Console Agent configuration are verified.

## Verification

Run an Agent with the MCP tools against the real Node proxy and isolated Paperless instance, including allow/deny and delegated-Agent cases. Confirm a selected document reaches the sandbox only through the authorized Session resource path. Use existing MCP registry/proxy and Session binding integration tests as regression precedents; a catalog-row test alone is insufficient.

## Comments

### 2026-11-02 implementation and impact audit

Candidate branch: `codex/paperless-mcp-07`. Node only; no deployment, migration, or production authorization. The reserved `https://paperless.oma.internal/<connection-id>/mcp` Agent URL is handled inside Node's existing authenticated MCP proxy and is never fetched over the network. The proxy resolves the Session and currently executing Agent, applies tool allow/deny to discovery and calls, and checks the Session creator plus executing Agent owner against the tenant-scoped connection. The Paperless API credential remains in the Node Vault boundary and is rechecked on every request. The only tools are `search_documents` and `get_document_metadata`; results are an explicit metadata allowlist without document content, download URL, credential, or binary bytes. Dynamic private catalog entries appear only for usable, authorized connections after this endpoint is wired. Discovery is distinct from the Agent's optional MCP binding and from live Paperless health. A search hit is only a document ID; Session attach still uses ticket 04's pinned-version Resource Access and byte validation path.

| Impact path | Decision |
| --- | --- |
| Console/API | Existing Agent MCP configuration and MCP Registry list can display a dynamic per-connection entry. Public `mcp-proxy` now checks Session `use` access before routing. |
| Platform-owned Agents and document extraction | They have no Paperless MCP binding and retain their prior behavior. Missing historical `created_by` cannot authorize a new Paperless MCP call. |
| Package publication/testing | Agent Package MCP bindings retain their existing shape; no package schema change. |
| Scheduled/background | A scheduled Session with a Paperless MCP Agent must still have an authorized Session creator and executing Agent owner. Ordinary scheduled Sessions are unaffected. |
| Integrations/evaluations | Existing Airtable, Notion, and custom MCP target resolution stays on the prior proxy path. Evaluation Agents without this binding are unaffected. |
| Delegation | In-process callable Agents use their own MCP binding and policy plus their owner identity. A callable Agent without the binding or connection scope is denied. |
| Local runtime/historical | The public MCP proxy can use the root Session snapshot. Older Sessions without Paperless MCP URLs retain existing behavior. ACP delegated identity is not separately represented by the current external runtime protocol; it must not be claimed as covered. |

REST/SDK mapping: the MCP proxy is an execution-runtime protocol, and its access check changes no typed SDK product method. The dynamic MCP Registry entries use the existing `McpRegistryResource.list` response shape; no SDK source change or changeset is needed. Builder MCP decision: **no tool change**. Agent owners select an authorized connection and tool policy through existing Agent configuration and the Console registry picker; Builder does not need a Paperless Session or document tool. The MCP facade does not change the Operator MCP Session collaboration boundary.

Local verification: main-node typecheck and focused Paperless/MCP/SDK discovery tests pass. An ephemeral Node HTTP server with the actual `/v1/mcp-proxy` route and MCP SDK connected to isolated Paperless-ngx 3.4.1 at `127.0.0.1:18000`: `tools/list`, metadata for document 2, and search worked. A delegated Agent's narrower policy removed metadata from discovery and rejected a direct call; a delegated Agent owner outside connection scope was denied. The token was read from a local 0600 file, not printed or committed. Enterprise DEV/UAT and complete Session/sandbox attachment under this MCP discovery flow remain parent integration gates.

### 2026-11-02 integration review

Merged `codex/paperless-mcp-07` into `codex/paperless-resource-integration` at `46854c5`. Review found that the Console treated a managed Paperless catalog entry as a custom registration and offered irrelevant Vault credential matching and generic probing. The integration branch now recognizes the reserved connection URL in the Agent form, shows the two fixed metadata tool names for allow/deny policy, and leaves Paperless connection management to its own resource surface. This is an additive Console fix; `PaperlessDocumentService.resolve` and `.bytes` retain their ticket 04 contract for ticket 05 integration.

Integrated checks: `pnpm --filter @open-managed-agents/main-node typecheck` passed; focused main-node Paperless/MCP registry/proxy tests passed (18 passed, 1 live test skipped); SDK discovery contract plus Paperless MCP/proxy tests passed (17 passed); `pnpm --filter managed-agents-console typecheck` passed; Agent form test passed (39 passed) using Vite's runner config loader and a process-local `__dirname` preload to avoid sandbox-denied writes under `node_modules`. The skipped live test requires `OMA_PAPERLESS_TEST_TOKEN_FILE` and an isolated Paperless instance at `127.0.0.1:18000`; neither is present in this integration checkout. The prior implementer live result above is recorded evidence, not a new integrated pass. A full Agent Session selecting a search result and mounting only a separately authorized pinned resource, plus deployed Console/UAT observation, remains unverified. Execution stays `in-progress` and acceptance boxes remain open until those gates have evidence.


### 2026-11-03 isolated Agent execution acceptance

Candidate: integration `ce1eef7` plus the committed `paperless-agent-live.test.ts` acceptance fixture in this change. Latest integration was merged before the final run. This closes the local implementation ticket; enterprise DEV/UAT and deployed Console observation remain the parent spec's separate acceptance gate. No production deployment, external publication, database migration or push occurred.

The new [live Agent acceptance test](../../../apps/main-node/test/paperless-agent-live.test.ts) runs production `buildTools` and `DefaultHarness` with a deterministic model emitting real MCP tool calls. The root Agent discovers and executes search and metadata through the actual Node HTTP `/v1/mcp-proxy` route into isolated Paperless-ngx 3.4.1 at `127.0.0.1:18000`. Only model inference is simulated; MCP discovery, protocol, execution, Paperless requests, credential resolution, document validation and sandbox transfer remain real. Authentication fixture headers supply identities, while real SQLite `ResourceAccessStore` + `NodeResourceAccess` enforce-mode middleware and the production proxy's Session-use callback decide authorization. Session/Agent business persistence uses ordinary in-memory repositories. Worker control callbacks retain the separate environment-key boundary.

| Acceptance path | Observation |
| --- | --- |
| Wired endpoint / catalog distinction | Existing catalog/registry tests pass; live SDK and Agent tool registration discover both metadata tools only after a configured Agent binding. Reserved endpoint is served by Node, not fetched as an external host. |
| Executing root Agent | Harness emits `agent.mcp_tool_use` and successful `agent.mcp_tool_result` for `search_documents` and `get_document_metadata` against real Paperless. Result keys are metadata allowlisted; document body/download URL are absent and credentials are absent from observed Agent events and checked HTTP responses. |
| Executing delegated Agent | A delegated config supplied as `executingAgent` discovers/executes only search. Metadata appears in both allow and deny lists and is denied even on a direct forged call. A different delegated owner outside connection scope is rejected. This is the in-process delegated binding; ACP's protocol still has no separate delegated-identity representation. |
| Binding independence | Session resource list is empty after successful MCP calls; `download_document` is rejected as an unknown MCP tool. The chosen hit must pass the separate SDK Session-resource route. Real enforce-mode Resource Access denies an unrelated operator's attach; stale displayed checksum returns 409 and a nonexistent concrete version returns 422. |
| Actual mount | Only a separately authorized pinned original reaches the actual external OpenSandbox service at `127.0.0.1:18080`, via production `EnvironmentWorkService`, `RemoteSandboxProvider`, `OpenSandboxSessionRunner`, and `NodeSessionFileMounter`. Exactly one attachment's sandbox `sha256sum` equals the SDK-bound checksum and the separately integrity-checked source bytes. Successful final fixture: document 6, version 6, original, 649 bytes, SHA-256 `cae0453b0916631fda78a9227ad9793593720051dc8487d523c463eb27447981`. |
| Fail-closed paths | Wrong Workspace and unrelated principal proxy calls return 403. Disabled connection and revoked credential fail discovery; revoked credential also fails a tool call after discovery. An allowed but unavailable loopback upstream returns a visible RPC error. Invalid tool does not create a binary channel. |
| Compatibility | Existing Paperless connection/document, MCP proxy and registry, SDK discovery, custom catalog, Airtable/Notion compatibility tests pass. Prior integrated Console Agent configuration verification remains applicable; this change modifies tests/evidence only. |

Final run at **2026-11-03 05:03 UTC**: **7 test files / 26 tests passed**, no live skip. Command (credential values were read from local 0600 files and never printed/committed):

```sh
PAPERLESS_TEST_TOKEN_FILE=/private/tmp/oma-paperless-it/token \
OPENSANDBOX_TEST_API_KEY_FILE=/private/tmp/oma-opensandbox-it/api_key \
OMA_PAPERLESS_TEST_TOKEN_FILE=/private/tmp/oma-paperless-it/token \
pnpm exec vitest run --config apps/main-node/vitest.config.ts \
  apps/main-node/test/paperless-agent-live.test.ts \
  apps/main-node/test/paperless-mcp-live.test.ts \
  apps/main-node/test/paperless-mcp.test.ts \
  apps/main-node/test/paperless-document.test.ts \
  apps/main-node/test/paperless-connections-route.test.ts \
  apps/main-node/test/mcp-proxy-route.test.ts \
  apps/main-node/test/sdk-discovery-contract.test.ts
```

`pnpm --filter @open-managed-agents/main-node typecheck` and `git diff --check` passed. No REST/SDK/Builder MCP contract change was made during this acceptance slice; the mapping and no-tool-change decision above still apply. Main-node typecheck covers production source, while Vitest executes this new test.

Verification caveat: an earlier package-script invocation forwarded a literal extra `--` and unexpectedly started the broader suite. It was interrupted after `environment-work-repo.test.ts` reported a failure in `persists sandbox destroy work with a distinct active key`; full diagnostic output was not obtained. This interrupted broad attempt is not a suite pass. The final explicitly filtered run above and the source typecheck are the completed checks. These local tests do not establish enterprise SSO identity delegation, deployed Console behavior, production health, a live model provider, or ACP delegated identity semantics.


### 2026-11-03 integrated acceptance after lifecycle merge

Candidate: `4c9deb0` on `codex/paperless-resource-integration`, merging acceptance commit `fde1408` onto `0cc495c`. The merge is limited to this ticket and `paperless-agent-live.test.ts`; it preserves the lifecycle/retention implementation, publication implementation, and bounded teardown fix already integrated. No production source, REST/SDK or Builder MCP contract changed in this merge; the impact and no-tool-change decisions above remain applicable.

At **2026-11-03 05:09 UTC**, the exact seven-file command documented above passed again against the existing isolated Paperless `127.0.0.1:18000` and OpenSandbox `127.0.0.1:18080`: **7 files / 26 tests passed, no skips**. This reruns the real Agent harness MCP calls, enforce-mode HTTP authorization negatives, separately authorized pinned resource binding, and verified external sandbox mount on the integrated lifecycle candidate. Main-node source typecheck passed. `git diff --check` passed. Credentials were read from the existing private files without being printed or committed.

Additional integrated neighboring check:

```sh
pnpm exec vitest run --config apps/main-node/vitest.config.ts \
  apps/main-node/test/node-output-collections.test.ts \
  apps/main-node/test/async-session-lifecycle.test.ts \
  apps/main-node/test/environment-work-repo.test.ts
```

Result: **2 files passed / 1 file failed; 25 tests passed / 1 failed**. All four output lifecycle tests passed, including `bounds teardown when it joins an already running manual collection`; the async Session lifecycle test also passed. The previously noted environment-work failure was reproduced with full diagnostics: `SqlEnvironmentWorkRepo > persists sandbox destroy work with a distinct active key`, `environment-work-repo.test.ts:463`, receives two `tenant-1` strings when querying SQLite `active_key`, while expecting the embedded-NUL composite Session/destroy keys. This neighboring failure is recorded as an unresolved existing check, not a pass; the acceptance merge changes neither that test nor its repository/service implementation. No source fix was attempted as part of this test/evidence-only merge.

The first sandboxed Vitest startup was blocked by a Vite temporary-file write outside the current writable checkout; the authorized rerun with filesystem/local-network access is the completed seven-file result above. Existing parent fullchain services and model fixture were left running. No push, deployment, data migration, or enterprise DEV/UAT/Console acceptance occurred.
