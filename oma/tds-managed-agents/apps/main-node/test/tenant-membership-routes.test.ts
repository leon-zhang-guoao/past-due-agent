import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  buildTenantRoutes,
  type TenantMemberRow,
  type TenantMembershipAdmin,
} from "@open-managed-agents/http-routes";

describe("tenant membership routes", () => {
  it("lets every member list only the active workspace", async () => {
    const app = makeApp([member("user-1", "member"), member("user-2", "owner")]);
    const ok = await app.request("/tenants/current/members");
    expect(ok.status).toBe(200);
    await expect(ok.json()).resolves.toMatchObject({ current_user_role: "member" });

    const foreign = await app.request("/tenants/tenant-b/members");
    expect(foreign.status).toBe(404);
  });

  it("prevents members from adding users", async () => {
    const app = makeApp([member("user-1", "member")]);
    const response = await app.request("/tenants/current/members", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "new@tdsynnex.com", role: "member" }),
    });
    expect(response.status).toBe(403);
  });

  it("prevents admins from granting owner", async () => {
    const app = makeApp([member("user-1", "admin"), member("user-2", "member")]);
    const response = await app.request("/tenants/current/members/user-2", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "owner" }),
    });
    expect(response.status).toBe(403);
  });

  it("surfaces last-owner protection", async () => {
    const app = makeApp([member("user-1", "owner")], {
      updateRole: async () => "last_owner",
    });
    const response = await app.request("/tenants/current/members/user-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: "The last owner cannot be demoted",
    });
  });
});

function member(userId: string, role: TenantMemberRow["role"]): TenantMemberRow {
  return {
    user_id: userId,
    name: userId,
    email: `${userId}@tdsynnex.com`,
    role,
    created_at: 1,
  };
}

function makeApp(
  initial: TenantMemberRow[],
  overrides: Partial<TenantMembershipAdmin> = {},
) {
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
    ...overrides,
  };
  const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-a");
    c.set("user_id", "user-1");
    await next();
  });
  app.route("/tenants", buildTenantRoutes({ services: {} as never, membershipAdmin: admin }));
  return app;
}
