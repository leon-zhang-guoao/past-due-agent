# 03: Manage and validate a Paperless connection

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

A Workspace administrator can configure a Paperless-ngx instance as an OMA-managed connection, keep its credential at the trusted server boundary, and see whether the connection has the document and task permissions needed for input and publication.

## Acceptance criteria

- [x] An authorized administrator can create, inspect, update and disable the connection through Console and typed SDK/API, with instance URL, approved scope, credential reference and non-secret health information visible.
- [x] OMA checks the target instance's actual API version and document/task access, distinguishing configured, authorized, reachable and failed states. Unknown or unsupported versions fail explicitly; target-instance behavior is measured before claiming support.
- [x] Credentials are never returned in ordinary API responses, Agent configuration, Session events, sandbox environment or logs. Rotation/revocation changes later operations without rewriting prior Agent versions or Session snapshots.
- [x] Workspace and principal permissions prevent unrelated users or API Keys from managing or using another connection; an administrator-approved service identity does not imply per-user Paperless ACL parity.
- [x] URL validation and request routing prevent a connection record from becoming an arbitrary outbound fetch target. Disabled or unhealthy connections do not appear usable to new bindings.
- [x] Existing MCP catalog entries, Vault/MCP credential matching and other integrations retain their behavior. Public REST and typed SDK contracts are tested together, with a required SDK changeset and recorded Builder MCP impact decision.

## Verification

Use typed SDK calls against actual Node HTTP routes and service authorization, with a deterministic Paperless API fixture for success and failure cases. Verify connection health against the isolated Paperless instance before completing this ticket. Exercise Console management and permission negatives; do not use an auth-disabled server as authorization evidence.

## Comments

- 2026-11-02: Claimed by `codex/paperless-connection-03` in the dedicated ticket 03 worktree.

### Implementation and contract review (2026-11-02)

Node adds tenant-scoped `paperless_connections` records and administrator routes at
`/v1/paperless-connections`: `GET /`, `GET /:id`, `POST /`, `PUT /:id`,
`POST /:id/disable`, and `POST /:id/verify`. `GET /available` is available
to Workspace members and returns only enabled, fully verified connections
whose principal allowlist includes the caller's User Account or API Key ID.
It rechecks the Vault credential and returns no Vault or credential IDs.
The SDK's `paperlessConnections` resource exposes matching `list`, `retrieve`,
`create`, `update`, `disable`, `verify`, and `listAvailable` methods with DTOs.
All write operations require the effective principal's live Workspace admin or
owner role. A Key's creator does not grant its role. The Console management page
uses the same REST routes. No connection token is stored in this table or
returned in responses. Probe resolves a current, active static bearer
credential from the tenant's Vault on each call, so rotation/revocation affects
the next verification without changing Agent/Session snapshots.

Outbound routing requires an exact origin in deployment-controlled
`OMA_PAPERLESS_ALLOWED_ORIGINS`; the API rejects URL paths, userinfo, query and
fragments and disables redirects. The default empty allowlist permits no
outbound Paperless probe. An optional credential `mcp_server_url` must match
the selected origin, preventing a credential bound to another service from
being sent there. This is an administrator-approved service identity and does
not claim per-user Paperless ACL parity.

Per the [official Paperless API contract](https://docs.paperless-ngx.com/api/#api-versioning),
JSON requests send `Accept: application/json; version=10`; the probe records
`X-Api-Version` and `X-Version`. The [official token contract](https://docs.paperless-ngx.com/api/#authorization)
requires `Authorization: Token <token>`. It checks `GET /api/documents/?page_size=1`
and `GET /api/tasks/?page_size=1` separately, then reads only the effective
`permissions` list from `GET /api/ui_settings/` to check `add_document` without
uploading a document. The settings response may contain a profile token, so
the body is never returned or logged. Unknown API versions, 406, document
denial, task denial, denied or unknown upload permission, revoked credentials
and network failure remain visible in health. `reachable` means all three
checks passed and is the only state available for new bindings; `authorized`
means a partial permission result and is not usable. This read-only preflight
does not prove object-level access to every document or that an arbitrary
upload will process successfully; ticket 06 verifies the actual publish task.
OMA does not mark an upload or publication successful from connection health.

**Builder MCP decision: no tool change.** This ticket configures a Workspace
resource and its server-side credential. It does not add Agent configuration,
validation or publication actions to Builder MCP. Existing MCP catalog,
credential matching and proxy paths are untouched. Reassess when Agent-level
Paperless policy is introduced.

| Impact path | Decision |
| --- | --- |
| Console / Node API / SDK | New management, availability and health contracts; exercised together. |
| Platform-owned Agents, extraction, Packages and evaluations | No Session or Agent schema/creation validation changes; existing File and test Session producers keep their contracts. |
| Scheduled/background work and delegation | No binding added in this ticket; later use must resolve the current credential and principal policy. |
| Integrations and local runtimes | MCP/Vault behaviors remain separate; no sandbox token or environment injection. |
| Historical Agents/Sessions and retention | No snapshot changes or deletion coupling; existing versions need no migration. |
| Cloudflare host | Excluded by on-premise scope in `CONTEXT.md`. |

### Verification evidence

Candidate: `codex/paperless-connection-03`.
`apps/main-node/test/paperless-connections-route.test.ts` exercises the typed
SDK through the Node Hono route and SQL store with live `NodeResourceAccess`,
including API Key role, cross-tenant denial, disabled/unhealthy availability,
URL rejection, rotation/revocation, version failure, task denial, and
publication permission grant/denial/unknown results. A
deterministic Paperless fixture checks outbound headers and request paths.
The same test, with `PAPERLESS_TEST_TOKEN_FILE` and `PAPERLESS_TEST_ORIGIN`,
passed against isolated Paperless-ngx **3.4.1** at `127.0.0.1:18000`:
all three JSON endpoints returned 200, `X-Api-Version: 10`, and
`X-Version: 3.4.1`; publication permission was `granted`, connection health
was `reachable`, and the response
contained no token. The token file, local Compose environment and URL are
test-only and are not committed. The test skips the real-instance case when
the token environment variable is absent. This is a local instance result,
not evidence about the enterprise instance.

Focused Node plus neighboring MCP registry tests: 9 passed with local instance.
Console management plus neighboring catalog tests: 4 passed. Main-node and
Console typechecks, SDK build, SDK wire-type freshness and SDK type tests passed.
An accidentally broad `pnpm ... test -- ...` invocation was interrupted; an
isolated run of unchanged `environment-work-repo.test.ts` had 20 pass and one
failure at `active_key` expectation (expected composite keys, got `tenant-1`).
No full-suite pass is claimed. No deployment or existing
data migration occurred. The new table is created by Node startup schema setup.

**Parent release gate, pending DEV/UAT:** The enterprise Paperless instance can
only be reached after OMA DEV/UAT deployment. Verify its observed version,
document/task/publication permissions, approved origin, current credential and
Console flow there before claiming enterprise compatibility or deployment
acceptance. This ticket's local isolated-instance acceptance is complete;
no enterprise compatibility is claimed.

