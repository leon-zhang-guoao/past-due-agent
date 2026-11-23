# Main-node Tenant-scoping Audit

Date: 2026-07-16

Scope: on-premise `apps/main-node` public API and the shared route packages it
mounts. The normative rules are defined in
[Workspace and Tenant Contract](./multi-tenancy.md).

## Result

All audited tenant-owned public resource routes resolve their ownership from
the authenticated request context and return `404` for cross-tenant resource
IDs. The following gaps were found and fixed during this audit:

1. `GET /v1/sessions/:id/memory_stores` read an unscoped join table without
   first validating the parent session's tenant.
2. Local/legacy sandbox monitoring used a process-global map without tenant
   ownership, leaking list results and allowing cross-tenant deletion of
   inactive records.
3. Thread SSE aliases opened a stream by session ID without first validating
   the tenant-owned parent session.
4. Integration routes authorized by `user_id` only. A user who belonged to
   multiple workspaces could see or mutate their objects from another active
   workspace, and install/webhook flows inferred the user's oldest tenant.
5. Integration updates validated tenant ownership before writing, but the SQL
   mutation itself used only the publication ID. Mutations now bind both
   `tenant_id` and publication ID.
6. Credential and OAuth continuation could fall back to the user's default
   workspace. Main-node now resolves the tenant from trusted request context,
   or from signed state/form token followed by the stored publication.

## Route Matrix

| Surface | Ownership enforcement | Audit result |
|---|---|---|
| Auth context | API key fixes tenant; `x-active-tenant` requires membership | Pass, regression tests added |
| Agents and versions | Service calls include `tenantId` for list/get/create/update/archive/delete | Pass; store tests cover cross-tenant operations |
| Sessions | Parent session is loaded with `(tenantId, sessionId)` before runtime/event operations | Pass after thread SSE fix |
| Session resources | Session service receives tenant; files are validated through tenant-owned file service | Pass |
| Session memory-store bindings | Parent session and target memory store are tenant validated; reads join through tenant-owned stores | Pass after Node route extraction/fix |
| Environments and worker keys | Operator routes use active tenant; worker routes derive tenant from scoped worker key | Pass |
| Vaults and credentials | Every vault/credential service call includes tenant and tenant-owned parent vault | Pass; service tests cover cross-tenant delete |
| Files | Metadata lookup uses tenant; blob key is reached only from validated metadata | Pass |
| Memory stores and memories | Every service call includes tenant and store ID | Pass |
| Skills | KV and blob prefixes include tenant | Pass |
| Model cards | CRUD and API-key access include tenant and card ID | Pass; service isolation tests exist |
| API keys and CLI tokens | Key is tenant-bound; list/revoke use active tenant; requested CLI tenant requires membership | Pass |
| Eval runs | Agent/run/environment operations include active tenant | Pass |
| Local sandboxes | In-memory records carry `tenant_id`; list/delete filter by active tenant; foreign IDs return 404 | Pass after fix |
| External sandboxes | SQL predicates include tenant; foreign IDs return 404 | Pass after fix |
| Integrations | Read/write requires both owning user and active tenant; mutations bind tenant in SQL; install/callback tenant comes from trusted context or signed publication state | Pass after fix |
| Dreams | Dream service calls include active tenant | Pass |
| Runtime list | Current main-node response is an empty deployment-local catalog | Not tenant-owned data yet |
| Harness catalog | Static server capability catalog | Intentionally global |
| Provider model listing | Live provider capability lookup; no stored tenant resource returned | Intentionally global |

## Non-user-authenticated Routes

These routes do not use the normal cookie/API-key middleware, but they do not
accept an arbitrary tenant from an untrusted request:

- Environment worker poll/ack/report derives tenant from a scoped worker key.
- Integration OAuth callbacks recover ownership from signed state and stored
  publication/application rows.
- Provider webhooks validate provider signatures/tokens, then use the stored
  installation/publication tenant.
- Internal service routes require the configured internal secret.

Any future route added to one of these families must document its trust anchor
and how it resolves the tenant-owned parent object.

## Regression Coverage

The focused main-node suite covers:

- API-key and active-membership tenant context.
- Cross-tenant local sandbox list/delete.
- Cross-tenant session memory-store binding reads.
- Both thread SSE aliases.
- Same-user, cross-workspace integration list/get behavior.
- Active tenant propagation into integration install requests.
- Membership role authorization, cross-workspace paths, and last-owner protection.

Run it with:

```bash
npm test -w apps/main-node -- \
  test/auth-tenant-context.test.ts \
  test/integrations-tenant-isolation.test.ts \
  test/session-route-tenant-isolation.test.ts \
  test/session-memory-stores-route.test.ts \
  test/sandbox-monitoring.test.ts \
  test/tenant-membership-routes.test.ts \
  test/tenant-membership-admin.test.ts
```

Store-level tenant tests remain the defense beneath the route suite for agents,
sessions, environments, files, vaults, model cards, evals, and workspace
backups.

## Known Verification Constraints

- The repository-wide typecheck is currently blocked by pre-existing Strands
  adapter errors under `apps/agent/src/harness/strands/`.
- `apps/main-node/test/install-bridge.test.ts` requires the native
  `better-sqlite3` binding, which is unavailable for the current Node runtime.
  The test process fails during database bootstrap before reaching assertions.
- The focused suite and typechecks for `apps/main-node`, `packages/http-routes`,
  `packages/integrations-core`, and `packages/integrations-adapters-cf` pass.
