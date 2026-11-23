import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  buildTenantRoutes,
  type TenantMemberRow,
  type TenantMembershipAdmin,
  type TenantOwnershipAdmin,
} from "./tenants";

describe("tenant membership routes", () => {
  it("lets every member list only the active workspace", async () => {
    const app = makeApp([member("user-1", "member"), member("user-2", "owner")]);
    const ok = await app.request("/tenants/current/members");
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ current_user_role: "member" });

    const foreign = await app.request("/tenants/tenant-b/members");
    expect(foreign.status).toBe(404);
  });

  it("prevents members and operators from managing workspace members", async () => {
    for (const role of ["member", "operator"] as const) {
      const app = makeApp([member("user-1", role)]);
      const response = await app.request("/tenants/current/members", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "new@tdsynnex.com", role: "member" }),
      });
      expect(response.status).toBe(403);
    }
  });

  it("prevents admins from granting or managing same-or-higher roles", async () => {
    const grantApp = makeApp([member("user-1", "admin"), member("user-2", "member")]);
    const grant = await grantApp.request("/tenants/current/members/user-2", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "owner" }),
    });
    expect(grant.status).toBe(403);

    const invite = await grantApp.request("/tenants/current/members", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "new@tdsynnex.com", role: "admin" }),
    });
    expect(invite.status).toBe(403);

    const promote = await grantApp.request("/tenants/current/members/user-2", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promote.status).toBe(403);

    const peerApp = makeApp([member("user-1", "admin"), member("user-2", "admin")]);
    const peer = await peerApp.request("/tenants/current/members/user-2", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    expect(peer.status).toBe(403);
  });

  it("allows owners to invite an operator", async () => {
    const app = makeApp([member("user-1", "owner")]);
    const response = await app.request("/tenants/current/members", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "new@tdsynnex.com", role: "operator" }),
    });
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({ data: { role: "operator" } });
  });

  it("allows only Admin or Owner to transfer a resource to another member", async () => {
    const transfers: unknown[] = [];
    const ownershipAdmin: TenantOwnershipAdmin = { transfer: async (input) => { transfers.push(input); return "transferred"; }, listAudit: async () => [], countOwned: async () => 0 };
    const app = makeApp([member("user-1", "admin"), member("user-2", "member")], { ownershipAdmin });
    const response = await app.request("/tenants/current/resources/agent/agent-1/transfer", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ target_user_id: "user-2" }),
    });
    expect(response.status).toBe(200);
    expect(transfers).toHaveLength(1);
  });

  it("defers owner changes to the ownership transfer workflow", async () => {
    const app = makeApp([member("user-1", "owner")]);
    const response = await app.request("/tenants/current/members/user-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Owner changes require the ownership transfer workflow",
    });
  });
});

function member(userId: string, role: TenantMemberRow["role"]): TenantMemberRow {
  return { user_id: userId, name: userId, email: `${userId}@tdsynnex.com`, role, created_at: 1 };
}

function makeApp(initial: TenantMemberRow[], overrides: Partial<TenantMembershipAdmin> & { ownershipAdmin?: TenantOwnershipAdmin } = {}) {
  const { ownershipAdmin, ...adminOverrides } = overrides;
  const rows = new Map(initial.map((row) => [row.user_id, row]));
  const admin: TenantMembershipAdmin = {
    getMember: async (_tenantId, userId) => rows.get(userId) ?? null,
    listMembers: async () => [...rows.values()],
    findUserByEmail: async (email) => ({ id: "user-new", name: "New User", email }),
    addMember: async ({ userId, role }) => {
      if (rows.has(userId)) return "exists";
      rows.set(userId, member(userId, role));
      return "added";
    },
    updateRole: async ({ userId, role }) => {
      const row = rows.get(userId);
      if (!row) return "not_found";
      rows.set(userId, { ...row, role });
      return "updated";
    },
    removeMember: async ({ userId }) => rows.delete(userId) ? "removed" : "not_found",
    ...adminOverrides,
  };
  const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-a");
    c.set("user_id", "user-1");
    await next();
  });
  app.route("/tenants", buildTenantRoutes({ services: {} as never, membershipAdmin: admin, ownershipAdmin }));
  return app;
}
