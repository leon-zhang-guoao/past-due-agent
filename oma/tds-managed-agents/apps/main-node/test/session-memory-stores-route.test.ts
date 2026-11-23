import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type {
  SqlClient,
  SqlRunResult,
  SqlSelectResult,
  SqlStatement,
} from "@open-managed-agents/sql-client";
import { buildSessionMemoryStoreRoutes } from "../src/routes/session-memory-stores.js";

describe("session memory-store tenant isolation", () => {
  it("returns 404 instead of exposing another tenant's bindings", async () => {
    const queries: string[] = [];
    const sql = new StubSqlClient((statement) => {
      queries.push(statement);
      if (statement.includes("FROM sessions")) return null;
      if (statement.includes("FROM session_memory_stores")) {
        return [{ store_id: "store-private", access: "read_write", created_at: 1 }];
      }
      return null;
    });
    const app = makeApp(sql);

    const response = await app.request("/sessions/session-b/memory_stores");

    expect(response.status).toBe(404);
    expect(queries.some((query) => query.includes("FROM session_memory_stores"))).toBe(false);
  });

  it("lists bindings after validating the session in the active tenant", async () => {
    const sql = new StubSqlClient((statement) => {
      if (statement.includes("FROM sessions")) return { id: "session-a" };
      if (statement.includes("FROM session_memory_stores")) {
        return [{ store_id: "store-a", access: "read_only", created_at: 1 }];
      }
      return null;
    });
    const app = makeApp(sql);

    const response = await app.request("/sessions/session-a/memory_stores");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: [{ store_id: "store-a", access: "read_only", created_at: 1 }],
    });
  });

  it("rejects invalid access instead of granting write access", async () => {
    const sql = new StubSqlClient((statement) => {
      if (statement.includes("FROM sessions")) return { id: "session-a" };
      return null;
    });
    const app = makeApp(sql);

    const response = await app.request("/sessions/session-a/memory_stores", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ store_id: "store-a", access: "readonly" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "access must be read_only or read_write",
    });
  });
});

function makeApp(sql: SqlClient) {
  const app = new Hono<{ Variables: { tenant_id: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-a");
    await next();
  });
  app.route("/sessions", buildSessionMemoryStoreRoutes({
    sql,
    memoryStoreExists: async () => true,
  }));
  return app;
}

class StubSqlClient implements SqlClient {
  constructor(
    private readonly resolve: (statement: string, params: unknown[]) => unknown,
  ) {}

  prepare(sql: string): SqlStatement {
    return new StubSqlStatement(sql, this.resolve);
  }

  async batch<T = unknown>(statements: SqlStatement[]): Promise<Array<SqlRunResult<T>>> {
    return Promise.all(statements.map((statement) => statement.run<T>()));
  }

  async exec(): Promise<void> {}
}

class StubSqlStatement implements SqlStatement {
  private params: unknown[] = [];

  constructor(
    private readonly statement: string,
    private readonly resolve: (statement: string, params: unknown[]) => unknown,
  ) {}

  bind(...params: unknown[]): SqlStatement {
    const next = new StubSqlStatement(this.statement, this.resolve);
    next.params = params;
    return next;
  }

  async run<T = unknown>(): Promise<SqlRunResult<T>> {
    this.resolve(this.statement, this.params);
    return { success: true, meta: { changes: 1 } };
  }

  async first<T = unknown>(): Promise<T | null> {
    return (this.resolve(this.statement, this.params) ?? null) as T | null;
  }

  async all<T = unknown>(): Promise<SqlSelectResult<T>> {
    const value = this.resolve(this.statement, this.params);
    return { results: (Array.isArray(value) ? value : []) as T[], meta: { changes: 0 } };
  }
}
