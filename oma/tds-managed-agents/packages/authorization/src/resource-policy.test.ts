import { describe, expect, it } from "vitest";
import {
  decideResourceAccess,
  type ResourceAccessContext,
  type ResourceAction,
  type ResourceRecord,
  type ResourceRole,
  type ResourceType,
} from "./index.js";

const actions: ResourceAction[] = ["read", "create", "update", "delete", "use", "manage"];
const types: ResourceType[] = [
  "session", "file", "artifact", "agent", "skill", "memory_store",
  "vault", "credential", "environment", "model_card", "api_key",
];
const normalTypes: ResourceType[] = ["session", "file", "artifact", "agent", "skill", "memory_store"];
const roles: ResourceRole[] = ["member", "operator", "admin", "owner"];
const context = (role: ResourceRole, type: "user" | "api_key" = "user"): ResourceAccessContext => ({
  tenantId: "tenant-1", principal: { type, id: "principal-1" }, role,
});
const record = (type: ResourceType, overrides: Partial<ResourceRecord> = {}): ResourceRecord => ({
  tenantId: "tenant-1", type, id: "resource-1", ownerType: "user",
  ownerId: "principal-1", visibility: "private", ...overrides,
});

describe("decideResourceAccess", () => {
  for (const principalType of ["user", "api_key"] as const) {
    for (const role of ["member", "operator"] as const) {
      describe(`${principalType} ${role}`, () => {
        it.each(normalTypes)("enforces ownership and sharing for %s", (type) => {
          const ctx = context(role, principalType);
          const canCreate = role === "operator" || type === "session" || type === "file" || type === "artifact" || type === "agent" || type === "skill" ||
            (type === "memory_store" && principalType === "user");
          const canActOnOwn = principalType === "user" || canCreate;
          for (const action of actions) {
            const own = record(type, { ownerType: principalType });
            expect(decideResourceAccess(ctx, action, type, own), `own ${action}`)
              .toBe(action === "manage" ? false : action === "create" ? canCreate : canActOnOwn);
            expect(decideResourceAccess(ctx, action, type, { ...own, ownerId: "other" }), `private ${action}`)
              .toBe(false);
            expect(decideResourceAccess(ctx, action, type, {
              ...own, ownerId: "other", visibility: "workspace",
            }), `shared ${action}`).toBe(action === "read" || (action === "use" && type !== "session"));
            expect(decideResourceAccess(ctx, action, type), `type capability ${action}`)
              .toBe(action === "read" || action === "use" || (canCreate && action !== "manage"));
          }
        });

        it.each(["credential", "environment", "model_card"] as const)(
          "limits %s to metadata/config reads and mediated use", (type) => {
            for (const action of actions) {
              for (const resource of [undefined, record(type), record(type, { ownerId: "other" })]) {
                expect(decideResourceAccess(context(role, principalType), action, type, resource))
                  .toBe(action === "use" || (action === "read" && type !== "credential"));
              }
            }
          },
        );
      });
    }
  }

  it.each(roles)("enforces tenant boundaries before %s grants", (role) => {
    for (const type of types) {
      for (const action of actions) {
        expect(decideResourceAccess(context(role), action, type,
          record(type, { tenantId: "tenant-2", visibility: "workspace" }))).toBe(false);
      }
    }
  });

  it.each(["admin", "owner"] as const)("allows human %s within the tenant", (role) => {
    for (const type of types) {
      for (const action of actions) {
        expect(decideResourceAccess(context(role), action, type, record(type, { ownerId: "other" }))).toBe(true);
        expect(decideResourceAccess(context(role), action, type)).toBe(true);
      }
    }
  });

  it.each(roles)("restricts API-key access for %s", (role) => {
    for (const action of actions) {
      for (const resource of [undefined, record("api_key")]) {
        expect(decideResourceAccess(context(role, "api_key"), action, "api_key", resource)).toBe(false);
        expect(decideResourceAccess(context(role), action, "api_key", resource))
          .toBe(role === "admin" || role === "owner");
      }
    }
  });

  it("allows admin keys on ordinary resources but never assigns keys owner privileges", () => {
    for (const type of types.filter((type) => type !== "api_key" && type !== "vault")) {
      for (const action of actions) {
        expect(decideResourceAccess(context("admin", "api_key"), action, type, record(type))).toBe(true);
        expect(decideResourceAccess(context("owner", "api_key"), action, type, record(type))).toBe(false);
        expect(decideResourceAccess(context("owner", "api_key"), action, type)).toBe(false);
      }
    }
  });

  it("allows an admin API key to use, but not configure, a Vault", () => {
    const ctx = context("admin", "api_key");
    expect(decideResourceAccess(ctx, "read", "vault", record("vault", { visibility: "workspace" }))).toBe(true);
    expect(decideResourceAccess(ctx, "use", "vault", record("vault", { visibility: "workspace" }))).toBe(true);
    for (const action of ["create", "update", "delete", "manage"] as const) {
      expect(decideResourceAccess(ctx, action, "vault", record("vault"))).toBe(false);
    }
  });

  it.each(["system", "service"] as const)("never gives %s a normal role", (type) => {
    for (const role of roles) {
      for (const resourceType of types) {
        for (const action of actions) {
          const ctx = { ...context(role), principal: { type, id: "principal-1" } };
          expect(decideResourceAccess(ctx, action, resourceType, record(resourceType))).toBe(false);
          expect(decideResourceAccess(ctx, action, resourceType)).toBe(false);
        }
      }
    }
  });

  it.each(["user", "api_key"] as const)("matches ownership type as well as ID for %s", (type) => {
    for (const action of ["read", "use", "update", "delete", "create"]) {
      expect(decideResourceAccess(context("operator", type), action, "agent",
        record("agent", { ownerType: type === "user" ? "api_key" : "user" }))).toBe(false);
    }
  });

  it("requires update as well as use for a read_write memory store binding", () => {
    const shared = record("memory_store", { ownerId: "other", visibility: "workspace" });
    for (const role of roles) {
      const ctx = context(role);
      expect(decideResourceAccess(ctx, "use", "memory_store", shared)).toBe(true);
      expect(decideResourceAccess(ctx, "use", "memory_store", shared) &&
        decideResourceAccess(ctx, "update", "memory_store", shared)).toBe(role === "admin" || role === "owner");
    }
    expect(decideResourceAccess(context("operator"), "update", "memory_store", record("memory_store"))).toBe(true);
  });

  it("lets member users create private memory stores but not workspace stores", () => {
    const ctx = context("member");
    expect(decideResourceAccess(ctx, "create", "memory_store")).toBe(true);
    expect(decideResourceAccess(ctx, "create", "memory_store", record("memory_store", {
      visibility: "private",
    }))).toBe(true);
    expect(decideResourceAccess(ctx, "create", "memory_store", record("memory_store", {
      visibility: "workspace",
    }))).toBe(false);
    expect(decideResourceAccess(context("member", "api_key"), "create", "memory_store")).toBe(false);
  });

  it.each(["agent", "skill"] as const)("lets member users create a private %s but not a workspace %s", (type) => {
    const ctx = context("member");
    expect(decideResourceAccess(ctx, "create", type)).toBe(true);
    expect(decideResourceAccess(ctx, "create", type, record(type, { visibility: "private" }))).toBe(true);
    expect(decideResourceAccess(ctx, "create", type, record(type, { visibility: "workspace" }))).toBe(false);
    expect(decideResourceAccess(context("member", "api_key"), "create", type)).toBe(true);
  });

  it("lets member users create private vaults but not workspace vaults", () => {
    const ctx = context("member");
    expect(decideResourceAccess(ctx, "create", "vault")).toBe(true);
    expect(decideResourceAccess(ctx, "create", "vault", record("vault", {
      visibility: "private",
    }))).toBe(true);
    expect(decideResourceAccess(ctx, "create", "vault", record("vault", {
      visibility: "workspace",
    }))).toBe(false);
    expect(decideResourceAccess(context("member", "api_key"), "create", "vault")).toBe(false);
  });

  it.each(["archive", "agent.update", "api_key.manage", "read_write", "", "toString"])(
    "denies unknown/unadapted action %s even for administrators", (action) => {
      expect(decideResourceAccess(context("owner"), action, "agent", record("agent"))).toBe(false);
    },
  );

  it.each(["memory", "unknown", "agents", "", "toString"])("denies unknown resource %s", (type) => {
    expect(decideResourceAccess(context("owner"), "manage", type)).toBe(false);
  });

  it("denies mismatched records and invalid boundary fields", () => {
    expect(decideResourceAccess(context("owner"), "read", "agent", record("file"))).toBe(false);
    for (const patch of [{ tenantId: "" }, { visibility: "unknown" }]) {
      expect(decideResourceAccess(context("owner"), "read", "agent",
        { ...record("agent"), ...patch } as ResourceRecord)).toBe(false);
    }
    for (const ctx of [
      { ...context("owner"), tenantId: "" },
      { ...context("owner"), principal: { type: "user" as const, id: "" } },
      { ...context("owner"), role: "unknown" } as unknown as ResourceAccessContext,
    ]) expect(decideResourceAccess(ctx, "create", "agent")).toBe(false);
  });

  it.each(types)("reserves unresolved %s records for administrators even when shared", (type) => {
    for (const patch of [
      { ownerType: null, ownerId: null },
      { ownerId: null },
      { ownerType: null },
      { migrationState: "unresolved" },
      { migrationState: "needs_review" },
      { migrationState: "pending_review" },
    ]) {
      const resource = record(type, { ...patch, visibility: "workspace" });
      for (const role of roles) {
        for (const action of actions) {
          expect(decideResourceAccess(context(role), action, type, resource))
            .toBe(role === "admin" || role === "owner");
        }
      }
    }
  });

  it.each([undefined, "legacy", "pending", "complete"])("migration state %s grants no access", (migrationState) => {
    const resource = Object.freeze(record("agent", { ownerId: "other", migrationState }));
    const ctx = Object.freeze(context("operator"));
    expect(decideResourceAccess(ctx, "update", "agent", resource)).toBe(false);
    expect(decideResourceAccess(ctx, "read", "agent", resource)).toBe(false);
  });
});
