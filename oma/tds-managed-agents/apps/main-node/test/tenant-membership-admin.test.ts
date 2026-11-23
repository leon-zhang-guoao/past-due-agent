import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type {
  SqlClient,
  SqlRunResult,
  SqlSelectResult,
  SqlStatement,
} from "@open-managed-agents/sql-client";
import { createTenantMembershipAdmin } from "../src/lib/tenant-membership-admin.js";

describe("tenant membership SQL authorization", () => {
  it("protects owner operations atomically", async () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
      CREATE TABLE membership (
        user_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, tenant_id)
      );
      INSERT INTO membership VALUES ('owner-1', 'tenant-a', 'owner', 1);
      INSERT INTO membership VALUES ('admin-1', 'tenant-a', 'admin', 2);
    `);
    const users = new Map([
      ["owner-1", { id: "owner-1", name: "Owner", email: "owner@tdsynnex.com" }],
      ["owner-2", { id: "owner-2", name: "Owner 2", email: "owner2@tdsynnex.com" }],
      ["admin-1", { id: "admin-1", name: "Admin", email: "admin@tdsynnex.com" }],
    ]);
    const admin = createTenantMembershipAdmin(new NodeSqliteClient(db), {
      getById: async (id) => users.get(id) ?? null,
      findByEmail: async (email) => [...users.values()].find((user) => user.email === email) ?? null,
    });

    await expect(admin.removeMember({
      tenantId: "tenant-a",
      userId: "owner-1",
      actorUserId: "admin-1",
    })).resolves.toBe("forbidden");

    await expect(admin.updateRole({
      tenantId: "tenant-a",
      userId: "owner-1",
      role: "admin",
      actorUserId: "owner-1",
    })).resolves.toBe("last_owner");

    await expect(admin.addMember({
      tenantId: "tenant-a",
      userId: "owner-2",
      role: "owner",
      actorUserId: "owner-1",
    })).resolves.toBe("added");

    await expect(admin.updateRole({
      tenantId: "tenant-a",
      userId: "owner-1",
      role: "admin",
      actorUserId: "owner-2",
    })).resolves.toBe("updated");
  });
});

class NodeSqliteClient implements SqlClient {
  constructor(private readonly db: DatabaseSync) {}

  prepare(sql: string): SqlStatement {
    return new NodeSqliteStatement(this.db, sql);
  }

  async batch<T = unknown>(statements: SqlStatement[]): Promise<Array<SqlRunResult<T>>> {
    return Promise.all(statements.map((statement) => statement.run<T>()));
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }
}

class NodeSqliteStatement implements SqlStatement {
  private params: unknown[] = [];

  constructor(private readonly db: DatabaseSync, private readonly sql: string) {}

  bind(...params: unknown[]): SqlStatement {
    const next = new NodeSqliteStatement(this.db, this.sql);
    next.params = params;
    return next;
  }

  async run<T = unknown>(): Promise<SqlRunResult<T>> {
    const result = this.db.prepare(this.sql).run(...this.params as never[]);
    return { success: true, meta: { changes: Number(result.changes) } };
  }

  async first<T = unknown>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params as never[]) as T | undefined) ?? null;
  }

  async all<T = unknown>(): Promise<SqlSelectResult<T>> {
    const rows = this.db.prepare(this.sql).all(...this.params as never[]) as T[];
    return { results: rows, meta: { changes: 0 } };
  }
}
