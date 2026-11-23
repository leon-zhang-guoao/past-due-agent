/** Independent resource policy. Adapters resolve roles and normalize archive to update. */
export type ResourceAction = "read" | "create" | "update" | "delete" | "use" | "manage";
export type ResourceType =
  | "session" | "file" | "artifact" | "agent" | "agent_package" | "skill" | "memory_store"
  | "vault" | "credential" | "environment" | "model_card" | "api_key";
export type ResourcePrincipalType = "user" | "api_key" | "system" | "service";
export type ResourceRole = "member" | "operator" | "admin" | "owner";

export interface ResourceAccessContext {
  tenantId: string;
  principal: { type: ResourcePrincipalType; id: string };
  role: ResourceRole;
}

export interface ResourceRecord {
  tenantId: string;
  type: ResourceType;
  id?: string;
  ownerType: ResourcePrincipalType | null;
  ownerId: string | null;
  visibility: "private" | "workspace";
  /** Informational only; migration never grants access. */
  migrationState?: string;
}

const actions: readonly string[] = ["read", "create", "update", "delete", "use", "manage"];
const resourceTypes: readonly string[] = [
  "session", "file", "artifact", "agent", "agent_package", "skill", "memory_store",
  "vault", "credential", "environment", "model_card", "api_key",
];
const roles: readonly string[] = ["member", "operator", "admin", "owner"];
const principalTypes: readonly string[] = ["user", "api_key", "system", "service"];

/**
 * With no record, answers whether the role can perform the action on some resource
 * of this type (e.g. UI capabilities or creation owned by this principal). This is
 * not authorization for a particular existing instance: adapters must supply it.
 *
 * Vault/credential use authorizes mediated use only, never raw secret disclosure.
 * Non-admin reads of infrastructure resources expose metadata/config only.
 * Memory Store read_write bindings must pass BOTH use and update checks.
 * Creation is capped by the current role. A human user who owns a resource
 * retains ordinary read/update/use/delete actions on it even if its role later
 * no longer permits creating that type. API-key principals remain role-capped.
 * User-account routes require a separate human-principal guard in the adapter.
 * Unknown actions/types fail closed, including archive and dotted permissions.
 */
export function decideResourceAccess(
  context: ResourceAccessContext,
  action: string,
  resourceType: string,
  resource?: ResourceRecord,
): boolean {
  if (!actions.includes(action) || !resourceTypes.includes(resourceType)) return false;
  if (!context.tenantId || !context.principal.id || !roles.includes(context.role)) return false;
  const { principal, role } = context;
  if (principal.type !== "user" && principal.type !== "api_key") return false;
  if (principal.type === "api_key" && role === "owner") return false;
  if (resource && (
    resource.tenantId !== context.tenantId || resource.type !== resourceType ||
    (resource.visibility !== "private" && resource.visibility !== "workspace")
  )) return false;

  const administrator = role === "admin" || role === "owner";
  // Key lifecycle and management are reserved for human administrators.
  if (resourceType === "api_key") return principal.type === "user" && administrator;
  // An API key may consume a Vault through a Session, but cannot create a
  // secret container or configure its credentials on behalf of a user.
  if (resourceType === "vault" && principal.type === "api_key" && action !== "read" && action !== "use") return false;
  if (administrator) return true;
  // Administrators can resolve legacy ownership; sharing cannot bypass resolution.
  if (resource && (
    (resource.migrationState !== undefined && resource.migrationState !== "resolved") || !resource.ownerId ||
    resource.ownerType === null || !principalTypes.includes(resource.ownerType)
  )) return false;

  if (["credential", "environment", "model_card"].includes(resourceType)) {
    return action === "use" || (action === "read" && resourceType !== "credential");
  }

  // Member principals may create private Agents and Skills for personal work.
  // Memory stores and Vaults are personal human-user resources: an API key
  // may consume an approved Vault but cannot create secret storage.
  const canCreateType = ["session", "file", "artifact"].includes(resourceType) || role === "operator" ||
    resourceType === "agent" || resourceType === "agent_package" || resourceType === "skill" ||
    ((resourceType === "memory_store" || resourceType === "vault") && principal.type === "user");
  const owns = resource?.ownerType === principal.type && resource.ownerId === principal.id;
  const canActOnOwnResource = principal.type === "user" || canCreateType;
  if (action === "create") {
    if (!canCreateType) return false;
    // The optional record is used by callers that are checking a concrete
    // create request. Without it, the capability means "can create a private
    // resource" for member users.
    if (role === "member" && ["agent", "skill", "memory_store", "vault"].includes(resourceType) && resource?.visibility === "workspace") return false;
    // Vaults contain credentials. Shared Vaults are always managed by a
    // human administrator; users may create personal private Vaults.
    if (resourceType === "vault" && resource?.visibility === "workspace") return false;
    return !resource || owns;
  }
  if (action === "manage") return false;

  if (!resource) {
    // Every normal role can discover shared resources; sessions can be used by owners.
    return action === "read" || action === "use" || canCreateType;
  }
  if (owns && canActOnOwnResource) return true;
  if (resource.visibility !== "workspace") return false;
  return action === "read" || (action === "use" && resourceType !== "session");
}
