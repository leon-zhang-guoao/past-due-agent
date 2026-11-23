// Tenants + me routes — workspace creation, current user, memberships,
// CLI token mint. Uses sql directly for tenant + membership reads since
// neither runtime exposes a "tenants service" abstraction yet.
//
// Differences vs CF:
//   - CF runs `shardPool.pickShardForNewTenant` after the tenant insert
//     so the new workspace's reads land on the right shard. Node has no
//     shard router; the create-tenant skip on Node is signalled by
//     `assignShard` being undefined.
//   - The /me/cli-tokens route reuses the api_keys table (kv on CF;
//     SQL row on Node) — both paths look identical from the route's POV.

import { Hono } from "hono";
import { nanoid } from "nanoid";
import type { RouteServicesArg } from "../types";
import { resolveServices } from "../types";

interface Vars {
  Variables: { tenant_id: string; user_id?: string };
}

interface MembershipRow {
  id: string;
  name: string;
  role: string;
  created_at: number;
}

export type TenantRole = "owner" | "admin" | "operator" | "member";

export interface TenantMemberRow {
  user_id: string;
  name: string;
  email: string;
  role: TenantRole;
  created_at: number;
}

export interface TenantMembershipAdmin {
  getMember(tenantId: string, userId: string): Promise<TenantMemberRow | null>;
  listMembers(tenantId: string): Promise<TenantMemberRow[]>;
  findUserByEmail(email: string): Promise<{ id: string; name: string; email: string } | null>;
  addMember(input: { tenantId: string; userId: string; role: TenantRole; actorUserId: string }): Promise<"added" | "exists" | "forbidden">;
  updateRole(input: { tenantId: string; userId: string; role: TenantRole; actorUserId: string }): Promise<"updated" | "not_found" | "last_owner" | "forbidden">;
  removeMember(input: { tenantId: string; userId: string; actorUserId: string }): Promise<"removed" | "not_found" | "last_owner" | "forbidden">;
}

export type TransferableResourceType = "agent" | "session" | "memory_store" | "memory" | "file" | "skill";

export interface TenantOwnershipAdmin {
  transfer(input: { tenantId: string; resourceType: TransferableResourceType; resourceId: string; actorUserId: string; targetUserId: string }): Promise<"transferred" | "not_found" | "forbidden">;
  listAudit(tenantId: string): Promise<Array<{ id: string; resource_type: string; resource_id: string; actor_user_id: string; previous_owner_id: string | null; new_owner_user_id: string; created_at: number }>>;
  countOwned(tenantId: string, userId: string): Promise<number>;
}

export interface TenantRoutesDeps {
  services: RouteServicesArg;
  /** Optional CF shard assignment. Returning binding name records the new
   *  tenant's shard in the control-plane DB. Node leaves this undefined. */
  assignShard?: (tenantId: string) => Promise<void>;
  /** Build the membership rows shape the runtime returns. CF returns
   *  unix-second timestamps; Node returns ms — let the runtime decide. */
  listMemberships?: (userId: string) => Promise<MembershipRow[]>;
  /** Where to write the tenant + membership rows on create. CF wraps
   *  D1.batch over the legacy `tenant`/`membership` tables (camelCase
   *  columns); Node uses the snake_case tenant tables. Returning the
   *  tenant_id confirms the insert. */
  createTenantAndMembership?: (input: {
    tenantId: string;
    name: string;
    userId: string;
  }) => Promise<void>;
  membershipAdmin?: TenantMembershipAdmin;
  ownershipAdmin?: TenantOwnershipAdmin;
}

export function buildTenantRoutes(deps: TenantRoutesDeps) {
  const app = new Hono<Vars>();

  const resolveTenant = (requested: string, active: string) =>
    requested === "current" ? active : requested === active ? requested : null;

  async function actor(c: import("hono").Context<Vars>, requested: string) {
    const tenantId = resolveTenant(requested, c.var.tenant_id);
    const userId = c.var.user_id;
    if (!tenantId) return { error: c.json({ error: "Workspace not found" }, 404) };
    if (!userId) return { error: c.json({ error: "Authenticated user required" }, 403) };
    if (!deps.membershipAdmin) {
      return { error: c.json({ error: "Membership management is not configured" }, 501) };
    }
    const member = await deps.membershipAdmin.getMember(tenantId, userId);
    if (!member) return { error: c.json({ error: "Workspace not found" }, 404) };
    return { tenantId, userId, member, admin: deps.membershipAdmin };
  }

  app.post("/", async (c) => {
    const userId = c.var.user_id;
    if (!userId) {
      return c.json({ error: "Cookie session required to create workspaces" }, 403);
    }
    const body = await c.req.json<{ name?: string }>().catch(() => ({}) as { name?: string });
    const name = (body.name ?? "").trim().slice(0, 80);
    if (!name) return c.json({ error: "name is required" }, 400);

    const tenantId = `tn_${nanoid(16)}`;

    if (deps.createTenantAndMembership) {
      await deps.createTenantAndMembership({ tenantId, name, userId });
    } else {
      const services = resolveServices(deps.services, c);
      const now = Date.now();
      await services.sql
        .prepare(
          `INSERT INTO "tenant" (id, name, "createdAt", "updatedAt") VALUES (?, ?, ?, ?)`,
        )
        .bind(tenantId, name, now, now)
        .run();
      await services.sql
        .prepare(
          `INSERT INTO "membership" (user_id, tenant_id, role, created_at)
           VALUES (?, ?, 'owner', ?)
           ON CONFLICT (user_id, tenant_id) DO NOTHING`,
        )
        .bind(userId, tenantId, now)
        .run();
    }

    if (deps.assignShard) {
      await deps.assignShard(tenantId);
    }

    return c.json(
      {
        id: tenantId,
        name,
        role: "owner",
        created_at: Date.now(),
      },
      201,
    );
  });

  app.get("/:tenantId/members", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    return c.json({
      data: await auth.admin.listMembers(auth.tenantId),
      current_user_role: auth.member.role,
      current_user_id: auth.userId,
      tenant_id: auth.tenantId,
    });
  });

  app.post("/:tenantId/members", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    if (!canManageMembers(auth.member.role)) return c.json({ error: "Insufficient role" }, 403);
    const body = await c.req.json<{ email?: string; role?: string }>()
      .catch(() => ({} as { email?: string; role?: string }));
    const email = (body.email ?? "").trim().toLowerCase();
    const role = parseRole(body.role ?? "member");
    if (!email) return c.json({ error: "email is required" }, 400);
    if (!email.endsWith("@tdsynnex.com")) {
      return c.json({ error: "Only @tdsynnex.com users can be added" }, 400);
    }
    if (!role) return c.json({ error: "role must be owner, admin, operator, or member" }, 400);
    if (role === "owner") {
      return c.json({ error: "Owner changes require the ownership transfer workflow" }, 403);
    }
    if (auth.member.role === "admin" && role === "admin") {
      return c.json({ error: "Admins cannot grant admin" }, 403);
    }
    const user = await auth.admin.findUserByEmail(email);
    if (!user) return c.json({ error: "Enterprise user not found" }, 404);
    const added = await auth.admin.addMember({
      tenantId: auth.tenantId,
      userId: user.id,
      role,
      actorUserId: auth.userId,
    });
    if (added === "forbidden") return c.json({ error: "Insufficient role" }, 403);
    if (added === "exists") return c.json({ error: "User is already a member" }, 409);
    return c.json({ data: { user_id: user.id, name: user.name, email: user.email, role } }, 201);
  });

  app.patch("/:tenantId/members/:userId", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    if (!canManageMembers(auth.member.role)) return c.json({ error: "Insufficient role" }, 403);
    const target = await auth.admin.getMember(auth.tenantId, c.req.param("userId"));
    if (!target) return c.json({ error: "Member not found" }, 404);
    const body = await c.req.json<{ role?: string }>()
      .catch(() => ({} as { role?: string }));
    const role = parseRole(body.role);
    if (!role) return c.json({ error: "role must be owner, admin, operator, or member" }, 400);
    if (target.role === "owner" || role === "owner") {
      return c.json({ error: "Owner changes require the ownership transfer workflow" }, 403);
    }
    if (auth.member.role === "admin" && (target.role === "admin" || role === "admin")) {
      return c.json({ error: "Admins cannot manage or grant admin" }, 403);
    }
    const result = await auth.admin.updateRole({
      tenantId: auth.tenantId,
      userId: target.user_id,
      role,
      actorUserId: auth.userId,
    });
    if (result === "forbidden") return c.json({ error: "Insufficient role" }, 403);
    if (result === "last_owner") return c.json({ error: "The last owner cannot be demoted" }, 409);
    if (result === "not_found") return c.json({ error: "Member not found" }, 404);
    return c.json({ data: { ...target, role } });
  });

  app.delete("/:tenantId/members/:userId", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    if (!canManageMembers(auth.member.role)) return c.json({ error: "Insufficient role" }, 403);
    const target = await auth.admin.getMember(auth.tenantId, c.req.param("userId"));
    if (!target) return c.json({ error: "Member not found" }, 404);
    if (target.role === "owner") {
      return c.json({ error: "Owner changes require the ownership transfer workflow" }, 403);
    }
    if (auth.member.role === "admin" && target.role === "admin") {
      return c.json({ error: "Admins cannot remove other admins" }, 403);
    }
    if (deps.ownershipAdmin && await deps.ownershipAdmin.countOwned(auth.tenantId, target.user_id) > 0) return c.json({ error: "Transfer this member's resources before removal" }, 409);
    const result = await auth.admin.removeMember({
      tenantId: auth.tenantId,
      userId: target.user_id,
      actorUserId: auth.userId,
    });
    if (result === "forbidden") return c.json({ error: "Insufficient role" }, 403);
    if (result === "last_owner") return c.json({ error: "The last owner cannot be removed" }, 409);
    if (result === "not_found") return c.json({ error: "Member not found" }, 404);
    return c.json({ id: target.user_id, deleted: true });
  });

  app.get("/:tenantId/resource-ownership-audit", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    if (!canManageMembers(auth.member.role)) return c.json({ error: "Insufficient role" }, 403);
    if (!deps.ownershipAdmin) return c.json({ data: [] });
    return c.json({ data: await deps.ownershipAdmin.listAudit(auth.tenantId) });
  });

  app.post("/:tenantId/resources/:resourceType/:resourceId/transfer", async (c) => {
    const auth = await actor(c, c.req.param("tenantId"));
    if ("error" in auth) return auth.error;
    if (!canManageMembers(auth.member.role)) return c.json({ error: "Only workspace Admins or Owners can transfer resources" }, 403);
    if (!deps.ownershipAdmin) return c.json({ error: "Resource transfer is not configured" }, 501);
    const resourceType = parseTransferableResourceType(c.req.param("resourceType"));
    if (!resourceType) return c.json({ error: "Unsupported resource type" }, 400);
    const body = await c.req.json<{ target_user_id?: string }>().catch(() => ({} as { target_user_id?: string }));
    if (!body.target_user_id) return c.json({ error: "target_user_id is required" }, 400);
    if (body.target_user_id === auth.userId) return c.json({ error: "Resource already belongs to the target member" }, 409);
    const target = await auth.admin.getMember(auth.tenantId, body.target_user_id);
    if (!target) return c.json({ error: "Target must be a workspace member" }, 404);
    const result = await deps.ownershipAdmin.transfer({ tenantId: auth.tenantId, resourceType, resourceId: c.req.param("resourceId"), actorUserId: auth.userId, targetUserId: target.user_id });
    if (result === "not_found") return c.json({ error: "Resource not found" }, 404);
    if (result === "forbidden") return c.json({ error: "Only workspace Admins or Owners can transfer resources" }, 403);
    return c.json({ resource_type: resourceType, resource_id: c.req.param("resourceId"), previous_owner_id: auth.userId, owner_id: target.user_id });
  });

  return app;
}

function canManageMembers(role: TenantRole): boolean {
  return role === "owner" || role === "admin";
}

function parseRole(value: string | undefined): TenantRole | null {
  return value === "owner" || value === "admin" || value === "operator" || value === "member"
    ? value
    : null;
}

function parseTransferableResourceType(value: string): TransferableResourceType | null {
  return value === "agent" || value === "session" || value === "memory_store" || value === "memory" || value === "file" || value === "skill" ? value : null;
}

export interface MeRoutesDeps {
  services: RouteServicesArg;
  authDisabled: boolean;
  /** Look up the user row by id. CF queries env.MAIN_DB.user; Node
   *  returns a stub since the user lives in the better-auth db (separate
   *  connection). */
  loadUser?: (userId: string) => Promise<{
    id: string;
    email?: string;
    name?: string | null;
    role?: string;
  } | null>;
  loadTenant?: (tenantId: string) => Promise<{ id: string; name: string } | null>;
  listMemberships?: (userId: string) => Promise<MembershipRow[]>;
  /** Mint a long-lived API key. Used by POST /v1/me/cli-tokens; reuses
   *  the api-keys storage. */
  mintApiKey?: (input: {
    tenantId: string;
    userId: string;
    name: string;
    source?: string;
  }) => Promise<{ id: string; key: string; prefix: string; createdAt: string }>;
  /** Validate (user, tenant) membership for x-active-tenant-style requests
   *  on the /me/cli-tokens path. */
  hasMembership?: (userId: string, tenantId: string) => Promise<boolean>;
}

export function buildMeRoutes(deps: MeRoutesDeps) {
  const app = new Hono<Vars>();

  app.get("/", async (c) => {
    const tenantId = c.var.tenant_id;
    if (deps.authDisabled) {
      return c.json({
        user: { id: "default", email: "default@local", name: "Default User", role: "owner" },
        tenant: { id: "default", name: "Default" },
        tenants: [{ id: "default", name: "Default", role: "owner" }],
      });
    }
    const userId = c.var.user_id;
    if (!userId) {
      return c.json({
        user: null,
        tenant: { id: tenantId, name: "" },
        tenants: [{ id: tenantId, name: "", role: "member" }],
      });
    }
    const [user, tenant, memberships] = await Promise.all([
      deps.loadUser ? deps.loadUser(userId) : Promise.resolve(null),
      deps.loadTenant ? deps.loadTenant(tenantId) : Promise.resolve(null),
      deps.listMemberships ? deps.listMemberships(userId) : Promise.resolve([]),
    ]);
    return c.json({
      user: user
        ? { id: user.id, email: user.email, name: user.name }
        : { id: userId, email: "", name: "" },
      tenant: tenant ?? { id: tenantId, name: "" },
      tenants: memberships,
    });
  });

  app.get("/tenants", async (c) => {
    const userId = c.var.user_id;
    if (deps.authDisabled || !userId) {
      return c.json({ data: [{ id: c.var.tenant_id, name: "", role: "member" }] });
    }
    const ms = deps.listMemberships ? await deps.listMemberships(userId) : [];
    return c.json({ data: ms });
  });

  app.post("/cli-tokens", async (c) => {
    const userId = c.var.user_id;
    const sessionTenant = c.var.tenant_id;
    if (!userId) {
      return c.json({ error: "Cookie session required to mint CLI tokens" }, 403);
    }
    const body = await c.req
      .json<{ tenant_id?: string; name?: string }>()
      .catch(() => ({}) as { tenant_id?: string; name?: string });

    const requested = body.tenant_id ?? sessionTenant;
    if (deps.hasMembership) {
      const ok = await deps.hasMembership(userId, requested);
      if (!ok) {
        return c.json(
          {
            type: "error",
            error: { type: "not_a_member", message: "Not a member of the requested tenant" },
          },
          403,
        );
      }
    }
    if (!deps.mintApiKey) {
      return c.json({ error: "CLI tokens not implemented on this server" }, 501);
    }
    const minted = await deps.mintApiKey({
      tenantId: requested,
      userId,
      name: body.name?.slice(0, 80) || "CLI",
      source: "cli",
    });
    return c.json(
      {
        key_id: minted.id,
        token: minted.key,
        tenant_id: requested,
        user_id: userId,
        created_at: minted.createdAt,
      },
      201,
    );
  });

  return app;
}
