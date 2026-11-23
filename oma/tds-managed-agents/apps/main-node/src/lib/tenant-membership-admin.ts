import type { SqlClient } from "@open-managed-agents/sql-client";
import type {
  TenantMemberRow,
  TenantMembershipAdmin,
} from "@open-managed-agents/http-routes";

export interface MembershipUserDirectory {
  getById(userId: string): Promise<{ id: string; name: string; email: string } | null>;
  findByEmail(email: string): Promise<{ id: string; name: string; email: string } | null>;
}

export function createTenantMembershipAdmin(
  sql: SqlClient,
  users: MembershipUserDirectory,
): TenantMembershipAdmin {
  const hydrate = async (row: {
    user_id: string;
    role: TenantMemberRow["role"];
    created_at: number;
  }): Promise<TenantMemberRow> => {
    const user = await users.getById(row.user_id);
    return {
      ...row,
      name: user?.name ?? row.user_id,
      email: user?.email ?? "",
    };
  };

  const getMember = async (tenantId: string, userId: string) => {
    const row = await sql.prepare(
      `SELECT user_id, role, created_at
         FROM membership
        WHERE tenant_id = ? AND user_id = ?`,
    ).bind(tenantId, userId).first<{
      user_id: string;
      role: TenantMemberRow["role"];
      created_at: number;
    }>();
    return row ? hydrate(row) : null;
  };

  const ownerCount = async (tenantId: string) => {
    const row = await sql.prepare(
      `SELECT COUNT(*) AS count FROM membership WHERE tenant_id = ? AND role = 'owner'`,
    ).bind(tenantId).first<{ count: number | string }>();
    return Number(row?.count ?? 0);
  };

  return {
    getMember,

    async listMembers(tenantId) {
      const rows = await sql.prepare(
        `SELECT user_id, role, created_at
           FROM membership
          WHERE tenant_id = ?
          ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                   created_at, user_id`,
      ).bind(tenantId).all<{
        user_id: string;
        role: TenantMemberRow["role"];
        created_at: number;
      }>();
      return Promise.all((rows.results ?? []).map(hydrate));
    },

    async findUserByEmail(email) {
      return users.findByEmail(email);
    },

    async addMember(input) {
      const result = await sql.prepare(
        `INSERT INTO membership (user_id, tenant_id, role, created_at)
         SELECT ?, ?, ?, ?
          WHERE EXISTS (
            SELECT 1 FROM membership actor
             WHERE actor.tenant_id = ? AND actor.user_id = ?
               AND (actor.role = 'owner' OR (actor.role = 'admin' AND ? IN ('member', 'operator')))
          )
         ON CONFLICT (user_id, tenant_id) DO NOTHING`,
      ).bind(
        input.userId,
        input.tenantId,
        input.role,
        Date.now(),
        input.tenantId,
        input.actorUserId,
        input.role,
      ).run();
      if (Number(result.meta?.changes ?? 0) > 0) return "added";
      return await getMember(input.tenantId, input.userId) ? "exists" : "forbidden";
    },

    async updateRole(input) {
      const result = await sql.prepare(
        `UPDATE membership AS target
            SET role = ?
          WHERE target.tenant_id = ? AND target.user_id = ?
            AND EXISTS (
              SELECT 1 FROM membership actor
               WHERE actor.tenant_id = target.tenant_id AND actor.user_id = ?
                 AND (
                   actor.role = 'owner'
                   OR (actor.role = 'admin' AND target.role IN ('member', 'operator') AND ? IN ('member', 'operator'))
                 )
            )
            AND (
              target.role <> 'owner'
              OR ? = 'owner'
              OR (SELECT COUNT(*) FROM membership WHERE tenant_id = target.tenant_id AND role = 'owner') > 1
            )`,
      ).bind(
        input.role,
        input.tenantId,
        input.userId,
        input.actorUserId,
        input.role,
        input.role,
      ).run();
      if (Number(result.meta?.changes ?? 0) > 0) return "updated";
      const existing = await getMember(input.tenantId, input.userId);
      if (!existing) return "not_found";
      const currentActor = await getMember(input.tenantId, input.actorUserId);
      if (!currentActor || (currentActor.role !== "owner" && currentActor.role !== "admin")) return "forbidden";
      if (currentActor.role !== "owner" && (existing.role === "owner" || existing.role === "admin" || input.role === "owner" || input.role === "admin")) {
        return "forbidden";
      }
      if (existing.role === "owner" && input.role !== "owner" && await ownerCount(input.tenantId) <= 1) {
        return "last_owner";
      }
      return "updated";
    },

    async removeMember(input) {
      const result = await sql.prepare(
        `DELETE FROM membership AS target
          WHERE target.tenant_id = ? AND target.user_id = ?
            AND EXISTS (
              SELECT 1 FROM membership actor
               WHERE actor.tenant_id = target.tenant_id AND actor.user_id = ?
               AND (actor.role = 'owner' OR (actor.role = 'admin' AND target.role IN ('member', 'operator')))
            )
            AND (
              target.role <> 'owner'
              OR (SELECT COUNT(*) FROM membership WHERE tenant_id = target.tenant_id AND role = 'owner') > 1
            )`,
      ).bind(input.tenantId, input.userId, input.actorUserId).run();
      if (Number(result.meta?.changes ?? 0) > 0) return "removed";
      const existing = await getMember(input.tenantId, input.userId);
      if (!existing) return "not_found";
      const currentActor = await getMember(input.tenantId, input.actorUserId);
      if (!currentActor || (currentActor.role !== "owner" && currentActor.role !== "admin")) return "forbidden";
      if (currentActor.role !== "owner" && (existing.role === "owner" || existing.role === "admin")) return "forbidden";
      if (existing.role === "owner" && await ownerCount(input.tenantId) <= 1) return "last_owner";
      return "not_found";
    },
  };
}
