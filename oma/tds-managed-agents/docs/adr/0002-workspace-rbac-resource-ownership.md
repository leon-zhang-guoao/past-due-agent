---
status: proposed
---

# Workspace RBAC with resource ownership

> Historical proposal. The current Node implementation and revised role/visibility,
> Memory inheritance, independent API-key role and migration contracts are described
> in [Workspace resource access rollout](../workspace-access-rollout.md). This
> proposal's member-create-all, published-Agent and entry-ownership assumptions
> are not the current model.

Adopt a small, centralized authorization model for every workspace (the existing `tenant`): fixed workspace roles, resource ownership for member mutations, and narrow request-time constraints. Keep the present `tenant_id` isolation model; authorization is an additional guard, not a replacement for it.

## Decision

The authorization decision is deny-by-default and evaluates, in order:

1. authenticated principal and active workspace membership;
2. resource tenancy (`resource.tenant_id === context.tenantId`);
3. workspace permission granted by the principal's role or API-key scope;
4. resource ownership when the permission is `*_own`;
5. resource-state and sensitive-resource constraints.

The first release has four fixed roles:

| Role | Intent |
| --- | --- |
| `owner` | Workspace sovereignty: owner transfer, workspace deletion, and every workspace permission. |
| `admin` | Manage workspace resources and non-owner membership; cannot grant, revoke, or remove an owner. |
| `operator` | Operationally manage collaborative resources, without membership, credentials, integrations, runtimes, or workspace sovereignty. |
| `member` | Create collaborative resources and mutate only resources that the member owns. |

Roles map to an explicit, versioned permission catalogue. They must not be implemented as a numeric rank: `operator` is a distinct permission bundle, not an implicit "between" role.

### Collaborative resources

Agents, sessions, memory stores, memory entries, skills, and files are collaborative resources. Their persisted record carries:

```ts
type Ownership = {
  tenant_id: string;
  created_by_type: "user" | "api_key" | "service" | "system";
  created_by_id: string;
};
```

Members may create them. A Member receives `*.update_own`, `*.archive_own`, and `*.delete_own` only when the ownership relation matches the actor. Admins and Owners receive the corresponding `*_any` permissions. Owner and Admin may transfer ownership, and every transfer is audited.

Memory requires two ownership levels: a memory-store owner controls store configuration; a memory-entry owner controls its entry. A memory write emitted during a user-started session inherits the initiating user's ownership, rather than attributing the write to the agent process.

### Sensitive resources and delegated execution

Vaults, credentials, environments, model cards, integrations, runtimes, and workspace-level API keys are sensitive resources. They are Admin/Owner managed in the first release. Member-created Agents or Sessions cannot attach them unless a separately authorized published configuration permits it.

An Agent with a credential is a delegated capability. Therefore a Member may run a published Agent only under the Agent's published execution policy; the Member may not alter its credential, environment, or attached-resource configuration.

### Principals and API keys

API keys are principals, not implicit workspace administrators. Each key has explicit scopes, a creator, revocation, optional expiry, and an optional `acting_user_id`. A key can exercise only the intersection of its scopes and the workspace authorization guardrails. Legacy tenant keys are migrated to an explicitly chosen scope profile before enforcement.

### Ownership transfer and membership removal

Removing a member removes future access but retains their resources in the workspace. Admins and Owners can list, transfer, archive, or delete those resources. Ownership transfer, role changes, credential changes, key changes, and destructive actions append an audit event containing actor, tenant, action, resource, result, and reason.

Owner changes are a dedicated transactional workflow. The database must guarantee that a workspace never reaches zero owners, including concurrent owner transfers, removals, or demotions.

## Module seam

Create `packages/authorization` with one caller-facing interface:

```ts
interface WorkspaceAuthorizer {
  getContext(identity: RequestIdentity): Promise<AuthorizationContext>;
  assert(
    context: AuthorizationContext,
    action: Permission,
    resource?: AuthorizableResource,
  ): Promise<void>;
}
```

Routes, internal handlers, queue consumers, and session lifecycle entry points cross this seam. They do not compare roles directly. The module owns role-to-permission mapping, ownership checks, API-key scope intersection, response masking policy, and authorization audit decisions. It has in-memory and SQL adapters for tests and runtimes.

## Non-goals for the first release

- User-defined roles or workspace-editable policy documents.
- Per-resource ACLs, groups, folders, or arbitrary sharing graphs.
- An external OpenFGA/OPA/Cedar dependency.
- Database row-level security as a substitute for application authorization.

The model can later add custom roles through `workspace_roles` and `role_permissions`, and ACL/relationship tuples if collaboration requirements demand them. The `owner` role remains system-defined and cannot be deleted.

## Rollout plan

1. Publish the permission matrix and add the authorization module behind audit-only mode.
2. Add ownership columns and indexes to CF D1, Node SQLite, and Node Postgres schemas; backfill historical records as known user owners or `system/legacy`.
3. Write ownership on every collaborative resource creation path, including session-originated writes.
4. Enforce Admin/Owner-only access for sensitive resources first.
5. Enforce `*_own` versus `*_any` on collaborative resource mutation routes and non-HTTP mutation paths.
6. Add transfer, member-removal workflow, audits, and scoped API keys.
7. Enable enforcement per resource family after authorization-matrix, cross-tenant, API-key, and owner-concurrency tests pass.

## Consequences

- The model is simpler than pure RBAC with a role per resource, while meeting Member ownership requirements.
- Creator metadata becomes a required part of resource lifecycle and migrations.
- Authorization is centralized, improving consistency across Cloudflare and Node runtimes.
- A published Agent's delegated access becomes explicit and auditable, preventing Member-created configuration from escalating to workspace credentials.
