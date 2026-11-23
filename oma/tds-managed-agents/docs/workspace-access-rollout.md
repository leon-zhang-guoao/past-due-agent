# Workspace resource access: design and rollout

This change targets the on-premise **main-node** host. It does not deploy the
application, modify a production database, or promise Cloudflare-host parity.

## Authorization contract

Authorization has two layers: Workspace Entitlement, then resource access.
The four experimental entitlements (`workflow_catalog`, `workflow_runs`,
`evaluation_plans`, `eval_runs`) remain default-off. Only a Super Admin identified
by `OMA_SUPER_ADMIN_EMAILS` can enable them per workspace in Organization Settings.
Console groups them under Experimental. Built-in Agent templates are independent.
In enforce mode, enabled experimental aggregate APIs require an admin/owner role
(including independently assigned admin keys). Their internal services can access
workspace-wide resources, so entitlement alone must not expose them to ordinary
members/operators. Fine-grained experimental access is not introduced here.

An authenticated User Account or API Key is the principal. Users have one of
`member`, `operator`, `admin`, `owner`; keys have an independently assigned
`member`, `operator`, or `admin` role. There are no custom roles or per-resource
allow/deny lists in the new model. Ownership never overrides the role ceiling.

| Resource / operation | member | operator | admin / owner |
| --- | --- | --- | --- |
| Create Session, File, or private Agent/Skill | Yes, owned by caller | Yes, owned by caller | Yes |
| Create private Memory Store | Human user only, owned by caller | Yes, owned by caller | Yes |
| Create private Vault | Human user only, owned by caller | Yes, owned by caller | Yes |
| Read/use shared Agent, Skill, File, Store | Yes | Yes | Yes |
| Update/delete another principal's resource | No | No | Yes, same workspace |
| Update/delete own resource | All owned normal resources | All owned normal resources | All |
| Read/use private resource | Own, within role ceiling | Own | All, same workspace |
| Configure Vault/Credential | Own private Vault only | Own private Vault only | Any Vault in the workspace |
| Configure Environment/Model Card | No | No | Yes |
| Create/revoke keys, assign roles, transfer ownership | No | No | Human admins/owners only |

`private` and `workspace` determine scope, not lifecycle permissions. Shared does
not mean editable. New Agents, Skills, Files, Memory Stores and Vaults default to private;
the SDK's optional `visibility` can request workspace scope. Sessions are created private. In Enforce mode, human workspace admins and owners can share individual Sessions with the workspace. Other members can list and open shared Sessions and read historical text messages. Session owners and administrators retain operation rights. Member principals may only create private Agents, Skills, Memory Stores and
Vaults; a human member may configure credentials only in their own private Vault.
Admin/owner access includes private resources but never another tenant.
The creator provenance and the current resource owner are separate.
The immutable built-in Skill catalog remains shared and usable; only exact catalog
IDs receive this exception, never arbitrary IDs with a `builtin_` prefix.

Standard actions are `read`, `create`, `update`, `delete`, `use`, `manage`.
Rename/archive use Session update; there is no `session.rename` permission.
Session creation and own lifecycle rights come together for member/operator.
Agent version references remain immutable; supported Session resource attachment
APIs remain available. Attaching a File/Store requires Session update plus target
use; read_write Store bindings also require Store update. Individual Memories
inherit their Store boundary. Skill/delegated-Agent bindings require target use.
Approved bindings permit mediated runtime use without granting direct resource
read or secret access. Sharing an Agent consequently shares its configured runtime
capability: review its dependencies before sharing. Changing visibility does not
retroactively remove an existing runtime binding or cancel running executions.

Ordinary infrastructure reads expose only safe metadata; Credential configuration
remains restricted. API keys cannot use human account/organization management or
runtime pairing endpoints, even with an admin role. Local runtime and other
workspace-wide configuration surfaces are administrator-restricted in enforce.

## Implementation boundaries

- `packages/authorization/src/resource-policy.ts`: pure role/scope decisions.
- `apps/main-node/src/lib/resource-access.ts`: live principal resolution, request
  authorization before handlers/SSE, dependency checks, response metadata, and
  request-local service scoping before SQL pagination.
- `resource-access-store.ts`: additive SQL tables, insert-only backfill and audit.
- `/v1/oma/access`: management API, also used by Console Workspace Access.
- Existing API-key hashes and business resource IDs/content are not regenerated.
  New keys default to member. Explicit roles are loaded on every request; changing
  a creator's role does not elevate an independently authorized key.
- Auth-disabled local development bypasses resource enforcement. Do not use that
  configuration for a shared or production deployment.
  Its self-status explicitly reports auth-disabled legacy behavior without inventing
  a user membership; workspace migration administration is not exposed in this mode.

## Phase 1 — inventory and compatibility

1. Back up the SQL database **and** associated blob/KV storage using the deployed
   storage backend's supported consistent backup procedure. Record application
   revision, schema, workspace/user/key/resource counts; test restoration in an
   isolated environment. Never use a live SQLite file copy as a consistent backup.
2. Deploy first to TEST. Startup creates additive `workspace_access_policy`,
   `resource_access`, `api_key_roles`, `access_audit`, and
   `resource_access_migrations` tables. A transaction-protected one-time marker
   places existing workspaces in legacy mode without overwriting prior decisions.
   Workspaces created after this migration default to enforce.
3. As a human workspace admin/owner, open Workspace Access. The read-only inventory
   preview API is `POST /v1/oma/access/migrate?dry_run=true`. **Run inventory** calls
   `POST /v1/oma/access/migrate`, which adds access records but does not enable
   enforcement. Repeat after correcting data or if resources are still being created.
4. Backfill uses trustworthy recorded user/key creator pairs, including archived
   resources. Flat creator columns take precedence over nested creator objects.
   No inference from names, emails, arbitrary metadata, or the current admin.
   Missing, system/imported, or malformed owners remain `needs_review`; inactive
   creator IDs are preserved without restoring a membership or granting a role.
5. Resolve pending resources explicitly in Workspace Access. Assign an existing
   workspace User or active API Key, or choose Workspace-managed custody. The last
   option is administrative custody, not a third authenticating principal; private
   workspace-managed resources are admin-only. Set shared scope deliberately for
   common Agents/Skills/Files/Stores; never bulk-share Session history.

For large legacy inventories, Workspace Access also provides **Apply safe defaults**.
It first performs a dry run, then requires explicit administrator confirmation before
calling `POST /v1/oma/access/migrate/defaults` with
`{"policy":"legacy_compatible","dry_run":false}`. This operation only handles
records with no owner or the `system/legacy` inventory sentinel; it never overwrites
a recorded user/API-key owner. Non-session resources become workspace-managed and
workspace-visible to preserve the old shared-resource behavior. Sessions remain
private and workspace-managed, so under enforce only admin/owner can operate them;
this intentional security trade-off is shown in the confirmation prompt. Any other
ambiguous records remain `needs_review` for targeted review. The operation is
idempotent and audited as `access.migrate_defaults`.

Backfill is resumable and insert-only: it never overwrites a reviewed owner or
visibility. Normal requests may lazily register previously unseen resources.
Historical ownership-transfer APIs synchronize inventoried owners in compatibility
mode; enforced transfers change the access record without rewriting creator audit.

## Phase 2 — keys and shadow verification

1. Inventory every active integration key and its app owner, resource dependencies,
   intended operations, and tested expected role. Do not derive admin from the key's
   creator or automatically promote existing users/keys.
2. Assign each key the minimum required role in Workspace Access. Revoke unused
   keys through API Keys. Preserve current secrets/hashes; no forced rotation is
   required by this migration. API-key management is human-admin-only immediately,
   including legacy workspaces, so communicate that intentional restriction first.
3. **Assigning an explicit key role takes effect immediately**, including during
   legacy/shadow, and removes creator identity fallback. Test each integration as
   it is converted; legacy/shadow is not a promise that key role assignment has no
   effect. An old unassigned key retains legacy resolution until enforcement.
4. Switch a pilot workspace to shadow. Existing resource access remains governed
   by legacy checks, while new denials are recorded as `shadow.denied`. Shadow is
   observation, **not** a confidentiality boundary. Private labels alone do not
   restrict legacy access. Review `GET /v1/oma/access/audit` (latest 100 records) and
   collect longer-term operational evidence externally as needed. Audit contains
   principal/action/resource identifiers, not API-key secrets or request bodies.
5. Test member/operator/human admin/key roles, both API aliases, pagination, private
   direct URLs, SSE/events/files, shared Agent dependency use, read_only vs
   read_write Memory binding, revoked keys, membership downgrade, and tenant mismatch.
   Test an Agent created **after** a key: shared resources are discovered by current
   scope, not a key-creation-time resource snapshot. Private user-owned Agents remain
   intentionally unavailable to an unrelated non-admin key.

## Phase 3 — enforce and observe

1. Arrange a short low-write rollout window for the pilot. Re-run inventory and
   resolve all warnings, unknown owners and active unassigned key roles.
2. Explicitly choose enforce (`PUT /v1/oma/access/mode`, `{"mode":"enforce"}`).
   The server repeats backfill and refuses with 409 while unresolved resources,
   unassigned active keys or inventory warnings remain. It never auto-promotes.
3. Run the role/resource acceptance checks again against real TEST storage and a
   sandbox worker. Confirm list counts/cursors, SDK integrations and existing
   running Sessions. Observe denied requests and user-reported missing resources.
4. Only after pilot sign-off, authorize and perform production rollout workspace
   by workspace. Keep experimental entitlements off except explicit test workspaces.

## Recovery and limitations

Changing mode back to shadow/legacy is an explicit human-admin operation. It
reopens legacy resource visibility: treat it as a security rollback, not a harmless
toggle. It does not undo key role assignments, ownership transfers, or revoke
running bindings. Prefer correcting a specific owner/visibility/role over broad
rollback. Do not delete side tables or clear the migration marker. Code rollback
to a revision without enforcement also reopens legacy access and requires approval.

Resource writes and access registration span existing SQL/KV service boundaries;
they are not a distributed transaction. If a request fails after a business write,
check the business record before retrying and rerun inventory. Existing idempotent
creates preserve the first owner. Out-of-band imports/deletes must be included in
the inventory review; stale access records never authorize a missing business
resource. Retain the backup/audit and investigate reconciliation errors before
enforcement rather than silently assigning resources.

Automated SQLite/policy/HTTP-boundary and SDK tests do not substitute for a TEST
deployment with the real PostgreSQL backend (if deployed), SSO, existing data, and
sandbox runtime. Large-workspace migration/load performance and post-deployment
acceptance must be measured in that environment before production approval.
