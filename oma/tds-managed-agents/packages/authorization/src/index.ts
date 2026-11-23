export { decideResourceAccess } from "./resource-policy.js";
export type {
  ResourceAction,
  ResourceType,
  ResourcePrincipalType,
  ResourceRole,
  ResourceAccessContext,
  ResourceRecord,
} from "./resource-policy.js";

export type WorkspaceRole = "owner" | "admin" | "operator" | "member";

export type Permission =
  | "agent.create"
  | "agent.update"
  | "agent.archive"
  | "agent.delete"
  | "session.create"
  | "session.update"
  | "session.archive"
  | "session.delete"
  | "memory_store.create"
  | "memory_store.update"
  | "memory_store.archive"
  | "memory_store.delete"
  | "memory.create"
  | "memory.update"
  | "memory.delete"
  | "skill.create"
  | "skill.update"
  | "skill.delete"
  | "file.delete"
  | "credential.manage";

export interface AuthorizationContext {
  tenantId: string;
  principal: {
    type: "user" | "api_key" | "service" | "system";
    id: string;
  };
  role: WorkspaceRole;
}

export interface WorkspaceMemberships {
  getRole(input: {
    tenantId: string;
    principal: AuthorizationContext["principal"];
  }): Promise<WorkspaceRole | null>;
}

export interface AuthorizableResource {
  tenantId: string;
  type: "agent" | "session" | "memory_store" | "memory" | "skill" | "file";
  createdBy: {
    type: AuthorizationContext["principal"]["type"];
    id: string;
  };
  /** User owner for a resource created through a Personal API Key. */
  createdByOwnerId?: string;
}

export class AuthorizationDeniedError extends Error {
  constructor(public readonly action: Permission) {
    super(`Not authorized to perform ${action}`);
    this.name = "AuthorizationDeniedError";
  }
}

export class WorkspaceMembershipRequiredError extends Error {
  constructor() {
    super("Workspace membership is required");
    this.name = "WorkspaceMembershipRequiredError";
  }
}

export interface WorkspaceAuthorizer {
  getContext(input: {
    tenantId: string;
    principal: AuthorizationContext["principal"];
  }): Promise<AuthorizationContext>;
  assert(
    context: AuthorizationContext,
    action: Permission,
    resource?: AuthorizableResource,
  ): void;
}

export function createWorkspaceAuthorizer(deps: { memberships?: WorkspaceMemberships } = {}): WorkspaceAuthorizer {
  return {
    async getContext(input) {
      const role = await deps.memberships?.getRole(input);
      if (!role) throw new WorkspaceMembershipRequiredError();
      return { ...input, role };
    },
    assert(context, action, resource) {
      if (resource && resource.tenantId !== context.tenantId) {
        throw new AuthorizationDeniedError(action);
      }

      if (context.role === "owner") return;

      if (context.role === "admin") {
        return;
      }

      if (context.role === "operator") {
        if (action.endsWith(".create") || action.endsWith(".update") || action.endsWith(".archive")) return;
      }

      if (context.role === "member") {
        if (action.endsWith(".create")) return;
        if (
          resource &&
          (action.endsWith(".update") || action.endsWith(".archive") || action.endsWith(".delete")) &&
          ((resource.createdBy.type === context.principal.type &&
            resource.createdBy.id === context.principal.id) ||
            (context.principal.type === "user" &&
              resource.createdBy.type === "api_key" &&
              resource.createdByOwnerId === context.principal.id))
        ) {
          return;
        }
      }

      throw new AuthorizationDeniedError(action);
    },
  };
}
