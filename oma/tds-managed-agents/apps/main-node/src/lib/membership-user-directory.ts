import type { MembershipUserDirectory } from "./tenant-membership-admin.js";

type PgPoolLike = {
  query<T extends { id: string; name: string; email: string }>(sql: string, params: string[]): Promise<{ rows: T[] }>;
};

type SqliteDbLike = {
  prepare(sql: string): {
    get(param: string): { id: string; name: string; email: string } | undefined;
  };
};

export function createPgMembershipUserDirectory(pgPool: PgPoolLike): MembershipUserDirectory {
  return {
    getById: async (id) => {
      const result = await pgPool.query<{ id: string; name: string; email: string }>(
        `SELECT id, name, email FROM "user" WHERE id = $1 LIMIT 1`,
        [id],
      );
      return result.rows[0] ?? null;
    },
    findByEmail: async (email) => {
      const result = await pgPool.query<{ id: string; name: string; email: string }>(
        `SELECT id, name, email FROM "user"
          WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email],
      );
      return result.rows[0] ?? null;
    },
  };
}

export function createSqliteMembershipUserDirectory(authDb: SqliteDbLike): MembershipUserDirectory {
  return {
    getById: async (id) => authDb
      .prepare(`SELECT id, name, email FROM "user" WHERE id = ? LIMIT 1`)
      .get(id) ?? null,
    findByEmail: async (email) => authDb
      .prepare(`SELECT id, name, email FROM "user"
                 WHERE LOWER(email) = LOWER(?) LIMIT 1`)
      .get(email) ?? null,
  };
}
