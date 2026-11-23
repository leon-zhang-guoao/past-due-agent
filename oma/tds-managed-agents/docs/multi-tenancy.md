# Workspace and Tenant Contract

This document is the normative multi-tenancy contract for the self-hosted
`main-node` runtime. It separates product terminology from storage terminology
and defines the isolation rules that every API and repository must preserve.

## Terminology

| Term | Meaning | Canonical identifier |
|---|---|---|
| Workspace | Product and Console name for a tenant boundary | `workspace.id` is the tenant ID |
| Tenant | API, request-context, and database name for the same boundary | `tenant.id`, exposed as `tenant_id` |
| User | A human identity authenticated by better-auth | `user.id` |
| Membership | The many-to-many relationship between a user and a tenant | `(user_id, tenant_id)` |
| Role | Workspace-local authorization label on a membership | `owner`, `admin`, or `member` |
| Active tenant | The tenant selected for one authenticated request | `c.var.tenant_id` |

For `main-node`, workspace and tenant are exactly the same domain object:

```text
workspace_id == tenant_id == tenant.id
```

There must not be a second workspace table or a translation layer that mints a
different workspace ID. API payloads continue to use `tenant_id`; the Console
may display the word "Workspace".

## Identity Relationships

```text
user 1 --- N membership N --- 1 tenant/workspace
                                  |
                                  +--- agents
                                  +--- sessions
                                  +--- environments
                                  +--- vaults and credentials
                                  +--- files and memory stores
                                  +--- skills and model cards
                                  +--- API keys
                                  +--- integrations
```

A user may create or join multiple workspaces and therefore may have multiple
`tenant_id` values. A role is not global to a user: the same user can be an
owner in one workspace and a member in another.

Creating `POST /v1/tenants` must atomically create:

1. one `tenant` row; and
2. one `membership` row for the caller with role `owner`.

Deleting a user must not imply deleting a tenant. Tenant deletion and ownership
transfer require an explicit workspace lifecycle operation.

## Request Tenant Resolution

Every protected `/v1/*` request must have exactly one active tenant before it
reaches a resource route. `createAuthMiddleware` resolves it in this order:

1. `AUTH_DISABLED=1`: use the reserved tenant `default`.
2. `x-api-key`: use the tenant permanently bound to the key.
3. Cookie session plus `x-active-tenant`: use it only after validating the
   caller's membership.
4. Cookie session without `x-active-tenant`: use the caller's oldest
   membership as the deterministic default.
5. Authenticated user with no membership: self-heal by creating a personal
   tenant and owner membership.

Clients must not send a tenant ID in a request body to override this context.
An endpoint that accepts `tenant_id` for a special operation, such as CLI token
minting, must independently verify membership before using it.

## Resource Ownership

The following is the required ownership model. The P0 tenant-scoping audit
tracks each route against this matrix. See the completed
[main-node tenant-scoping audit](./tenant-scoping-audit.md).

| Resource | Ownership rule | Required lookup rule |
|---|---|---|
| Agent and agent version | Tenant-owned | Match both resource ID and active `tenant_id` |
| Session and event log | Tenant-owned | Session lookup must resolve within active `tenant_id` |
| Environment | Tenant-owned | Match both environment ID and active `tenant_id` |
| Vault and credential | Tenant-owned through vault | Verify vault belongs to active `tenant_id` before credential access |
| File | Tenant-owned | Metadata and bytes must resolve through active `tenant_id` |
| Memory store, memory, version | Tenant-owned through memory store | Verify store-to-tenant mapping before every child operation |
| Skill | Tenant-owned | Match both skill ID and active `tenant_id` |
| Model card | Tenant-owned | Match both model card ID and active `tenant_id` |
| API key and CLI token | Tenant-owned | Key resolution fixes the request tenant; list/revoke stay tenant-scoped |
| Evaluation run | Tenant-owned | Match both run ID and active `tenant_id` |
| Runtime and sandbox registration | Tenant-owned | Registration and lookup must use active `tenant_id` |
| Integration installation/publication | Tenant-owned | Provider IDs are never sufficient without active `tenant_id` |
| Membership | Tenant-owned administration data | Target tenant comes from the path and must equal active `tenant_id` |

Resource identifiers are locators, not authorization. A globally unique ID does
not permit a route to call `getById(id)` without a tenant predicate or a
tenant-validated parent lookup.

For resources with child rows, the child does not need a duplicated `tenant_id`
column only when every access path first loads the parent with both parent ID
and active tenant. Otherwise the child row must carry `tenant_id` directly.

## Role Contract

The database stores `owner`, `admin`, and `member`. Membership-management
routes enforce these roles server-side; tenant membership is independently
enforced whenever a user selects an active workspace.

The target P0 authorization matrix is:

| Capability | Owner | Admin | Member |
|---|---:|---:|---:|
| Read workspace resources | Yes | Yes | Yes |
| Create/update/delete workspace resources | Yes | Yes | Yes |
| List workspace members | Yes | Yes | Yes |
| Invite or remove members | Yes | Yes | No |
| Change `member` and `admin` roles | Yes | Yes | No |
| Grant/revoke `owner` | Yes | No | No |
| Rename/delete workspace | Yes | No | No |

The last owner membership must never be removed or demoted. Role authorization
must be checked server-side; hiding a Console control is not authorization.

## Membership Management API

Main-node exposes the active workspace membership surface at:

- `GET /v1/tenants/current/members`
- `POST /v1/tenants/current/members`
- `PATCH /v1/tenants/current/members/:userId`
- `DELETE /v1/tenants/current/members/:userId`

An explicit active tenant ID may replace `current`; any other tenant ID returns
`404`. Adding a member resolves an existing, verified `@tdsynnex.com` user by
email. It does not create an account or send an invitation. Users must complete
enterprise SSO sign-in once before an owner or admin can add them.

SQLite keeps better-auth users in `auth.db` and memberships in the main
database. The main-node adapter therefore reads role/ownership from the main
database and resolves display name/email through the better-auth user
directory. PostgreSQL uses the same contract through its shared database.

## Isolation Failure Semantics

- A user selecting a tenant without membership receives `403 not_a_member`.
- A resource ID that exists in another tenant must be indistinguishable from a
  missing resource and return `404`, preventing cross-tenant enumeration.
- A role that lacks permission inside a valid active tenant receives `403`.
- List endpoints return only rows from the active tenant.
- Create operations always write the active `tenant_id` from request context.
- Update and delete operations include active `tenant_id` in the write
  predicate, not only in a preceding read.

## Default Workspace and Migration Rules

`default` is a reserved tenant for `AUTH_DISABLED=1` and legacy self-host data.
It is not a shared tenant for authenticated users.

For authenticated deployments:

- New users receive a dedicated tenant and owner membership.
- Existing users without memberships are repaired on login.
- Legacy rows assigned to `default` require an explicit, idempotent migration;
  login self-healing must not silently reassign historical resources.
- Migration must produce a report of moved, skipped, ambiguous, and orphaned
  rows and must be safe to run repeatedly.

## Engineering Checklist

Every new tenant-owned endpoint must answer all of these in code and tests:

- Where does the active `tenant_id` come from?
- Does every list, read, update, and delete constrain by that tenant?
- Does create ignore caller-supplied ownership and use request context?
- Does a child-resource path validate its tenant-owned parent?
- Is a cross-tenant probe tested and returned as `404`?
- If the operation manages the workspace, is the membership role enforced?
