import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAuthMiddleware, type AuthActor } from "@open-managed-agents/auth";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { NodeResourceAccess } from "../src/lib/resource-access.js";
import { ResourceAccessStore } from "../src/lib/resource-access-store.js";
import { createNodeApiKeyStorage } from "../src/lib/node-api-key-storage.js";
import { McpRegistryStore } from "../src/lib/mcp-registry-store.js";
import { buildMcpRegistryRoutes } from "../src/routes/mcp-registry.js";

describe("authenticated MCP Catalog route", () => {
  let db: DatabaseSync;
  let app: Hono;
  let directory: McpRegistryStore;

  beforeEach(async () => {
    db = new DatabaseSync(":memory:");
    const sql = new BetterSqlite3SqlClient({
      prepare: (query) => {
        const statement = db.prepare(query);
        return {
          run: (...args: unknown[]) => {
            const result = statement.run(...args as SQLInputValue[]);
            return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
          },
          get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
          all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
        };
      },
      exec: (query) => db.exec(query),
      transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
        const run = ((...args: unknown[]) => fn(...args)) as T;
        return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
      },
    });

    db.exec(`CREATE TABLE tenant (id TEXT PRIMARY KEY);
      INSERT INTO tenant VALUES ('team-a'), ('team-b');
      CREATE TABLE membership (tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL);
      INSERT INTO membership VALUES ('team-a', 'alice', 'member', 1), ('team-a', 'bob', 'member', 2),
        ('team-a', 'admin', 'admin', 3), ('team-b', 'foreign-owner', 'owner', 4);
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT, name TEXT NOT NULL,
        prefix TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER
      );`);

    const accessStore = new ResourceAccessStore(sql);
    await accessStore.ensureSchema();
    const token = "oma_catalog_key_secret";
    db.prepare(`INSERT INTO api_keys (id, tenant_id, user_id, name, prefix, hash, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run("automation-key", "team-a", "admin", "Automation", "oma_catalog", sha256(token), 5);
    await accessStore.setKeyRole("team-a", "automation-key", "member");
    const apiKeys = createNodeApiKeyStorage(sql, accessStore);
    const access = new NodeResourceAccess(accessStore, sql, new InMemoryKvStore());
    directory = new McpRegistryStore(sql);
    await directory.ensureSchema();

    const auth = createAuthMiddleware({
      disabled: false,
      resolveSession: async (headers) => {
        const userId = headers.get("x-test-user");
        return userId ? { userId } : null;
      },
      resolveApiKey: async (apiKey) => {
        const record = await apiKeys.findByHash(sha256(apiKey));
        return record ? {
          tenantId: record.tenant_id,
          userId: record.user_id,
          apiKeyId: record.id,
          apiKeyName: record.name,
        } : null;
      },
      defaultTenantForUser: async (userId) => {
        const row = db.prepare("SELECT tenant_id FROM membership WHERE user_id = ? ORDER BY created_at LIMIT 1")
          .get(userId) as { tenant_id: string } | undefined;
        return row?.tenant_id ?? null;
      },
      hasMembership: async (userId, tenantId) => !!db.prepare(
        "SELECT 1 FROM membership WHERE user_id = ? AND tenant_id = ?",
      ).get(userId, tenantId),
      ensureTenantForUser: async () => "unassigned",
    });

    app = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
    app.use("/v1/*", auth);
    app.route("/v1/mcp-registry", buildMcpRegistryRoutes({
      store: directory,
      context: (tenantId, actor) => access.context(tenantId, actor),
    }));

    await directory.create("team-a", {
      name: "Shared Inventory", url: "https://inventory.example.test/mcp", type: "http",
      description: "Warehouse inventory", systems: ["ERP"], data: ["Stock levels"], visibility: "workspace",
      owner_type: "user", owner_id: "alice",
    });
    await directory.create("team-a", {
      name: "Alice Private", url: "https://alice.example.test/mcp", type: "http",
      description: "Alice private data", systems: [], data: [], visibility: "private",
      owner_type: "user", owner_id: "alice",
    });
    await directory.create("team-a", {
      name: "Bob Private", url: "https://bob.example.test/mcp", type: "http",
      description: "Bob private data", systems: [], data: [], visibility: "private",
      owner_type: "user", owner_id: "bob",
    });
    await directory.create("team-a", {
      name: "Admin Private", url: "https://admin.example.test/mcp", type: "http",
      description: "Admin private data", systems: [], data: [], visibility: "private",
      owner_type: "user", owner_id: "admin",
    });
    await directory.create("team-a", {
      name: "Key Private", url: "https://key.example.test/mcp", type: "http",
      description: "Key private data", systems: [], data: [], visibility: "private",
      owner_type: "api_key", owner_id: "automation-key",
    });
    await directory.create("team-b", {
      name: "Other Workspace", url: "https://other.example.test/mcp", type: "http",
      description: "Other workspace data", systems: [], data: [], visibility: "workspace",
      owner_type: "user", owner_id: "foreign-owner",
    });
  });

  afterEach(() => db.close());

  it("returns workspace and caller-owned entries while hiding other private and tenant entries", async () => {
    const response = await app.request("/v1/mcp-registry", { headers: { "x-test-user": "alice" } });
    expect(response.status).toBe(200);
    const names = (await response.json() as { data: Array<{ name: string }> }).data.map((entry) => entry.name);
    expect(names).toContain("Shared Inventory");
    expect(names).toContain("Alice Private");
    expect(names).not.toContain("Bob Private");
    expect(names).not.toContain("Admin Private");
    expect(names).not.toContain("Key Private");
    expect(names).not.toContain("Other Workspace");
  });

  it("keeps API Keys within their own role and owner scope instead of using the creator", async () => {
    const response = await app.request("/v1/mcp-registry", {
      headers: { "x-api-key": "oma_catalog_key_secret", "x-active-tenant": "team-b" },
    });
    expect(response.status).toBe(200);
    const names = (await response.json() as { data: Array<{ name: string }> }).data.map((entry) => entry.name);
    expect(names).toContain("Shared Inventory");
    expect(names).toContain("Key Private");
    expect(names).not.toContain("Admin Private");
    expect(names).not.toContain("Alice Private");
    expect(names).not.toContain("Other Workspace");
  });

  it("allows workspace admins to discover private entries and rejects a non-member tenant selection", async () => {
    const admin = await app.request("/v1/mcp-registry", { headers: { "x-test-user": "admin" } });
    expect(admin.status).toBe(200);
    const names = (await admin.json() as { data: Array<{ name: string }> }).data.map((entry) => entry.name);
    expect(names).toContain("Alice Private");
    expect(names).toContain("Bob Private");
    expect(names).toContain("Admin Private");
    expect(names).not.toContain("Other Workspace");

    const denied = await app.request("/v1/mcp-registry", {
      headers: { "x-test-user": "alice", "x-active-tenant": "team-b" },
    });
    expect(denied.status).toBe(403);
  });
});

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
