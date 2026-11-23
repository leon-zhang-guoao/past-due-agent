import { describe, expect, it } from "vitest";
import { AuthorizationDeniedError, createWorkspaceAuthorizer } from "./index.js";

const authorizer = createWorkspaceAuthorizer();

describe("WorkspaceAuthorizer", () => {
  it("allows a member to update an agent they created", () => {
    expect(() => authorizer.assert(member("user-1"), "agent.update", agent("user-1"))).not.toThrow();
  });

  it("denies a member from updating another member's agent", () => {
    expect(() => authorizer.assert(member("user-1"), "agent.update", agent("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("allows a member to delete only their own agent", () => {
    expect(() => authorizer.assert(member("user-1"), "agent.delete", agent("user-1"))).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "agent.delete", agent("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("allows a member to manage only their own session", () => {
    expect(() => authorizer.assert(member("user-1"), "session.update", session("user-1"))).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "session.delete", session("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("allows a Personal API Key owner to manage a session created by their key", () => {
    expect(() => authorizer.assert(
      member("user-1"),
      "session.update",
      sessionCreatedByPersonalKey("key-1", "user-1"),
    )).not.toThrow();
  });

  it("denies a different member access to a Personal API Key owner's session", () => {
    expect(() => authorizer.assert(
      member("user-2"),
      "session.update",
      sessionCreatedByPersonalKey("key-1", "user-1"),
    )).toThrow(AuthorizationDeniedError);
  });

  it("denies a member overwriting another member's memory", () => {
    expect(() => authorizer.assert(member("user-1"), "memory.create")).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "memory.update", memory("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("allows only the owner to delete a memory store", () => {
    expect(() => authorizer.assert(member("user-1"), "memory_store.delete", memoryStore("user-1"))).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "memory_store.delete", memoryStore("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("denies a member deleting another member's skill", () => {
    expect(() => authorizer.assert(member("user-1"), "skill.update", skill("user-1"))).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "skill.delete", skill("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("denies a member deleting another member's file", () => {
    expect(() => authorizer.assert(member("user-1"), "file.delete", file("user-1"))).not.toThrow();
    expect(() => authorizer.assert(member("user-1"), "file.delete", file("user-2")))
      .toThrow(AuthorizationDeniedError);
  });

  it("allows an operator to manage any agent but not credentials", () => {
    expect(() => authorizer.assert(operator(), "agent.update", agent("user-1"))).not.toThrow();
    expect(() => authorizer.assert(operator(), "credential.manage")).toThrow(AuthorizationDeniedError);
  });

  it("allows an admin to manage another member's agent and credentials", () => {
    expect(() => authorizer.assert(admin(), "agent.update", agent("user-1"))).not.toThrow();
    expect(() => authorizer.assert(admin(), "credential.manage")).not.toThrow();
  });

  it("resolves the workspace role into an authorization context", async () => {
    const resolved = createWorkspaceAuthorizer({
      memberships: { getRole: async () => "operator" },
    });

    await expect(resolved.getContext({
      tenantId: "tenant-1",
      principal: { type: "user", id: "operator-1" },
    })).resolves.toMatchObject({ role: "operator", tenantId: "tenant-1" });
  });
});

function member(id: string) {
  return { tenantId: "tenant-1", principal: { type: "user" as const, id }, role: "member" as const };
}

function operator() {
  return { tenantId: "tenant-1", principal: { type: "user" as const, id: "operator-1" }, role: "operator" as const };
}

function admin() {
  return { tenantId: "tenant-1", principal: { type: "user" as const, id: "admin-1" }, role: "admin" as const };
}

function agent(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "agent" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}

function session(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "session" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}

function sessionCreatedByPersonalKey(keyId: string, ownerId: string) {
  return {
    tenantId: "tenant-1",
    type: "session" as const,
    createdBy: { type: "api_key" as const, id: keyId },
    createdByOwnerId: ownerId,
  };
}

function memory(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "memory" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}

function memoryStore(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "memory_store" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}

function skill(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "skill" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}

function file(createdById: string) {
  return {
    tenantId: "tenant-1",
    type: "file" as const,
    createdBy: { type: "user" as const, id: createdById },
  };
}
