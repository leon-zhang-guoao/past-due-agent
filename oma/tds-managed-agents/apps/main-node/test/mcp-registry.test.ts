import { describe, expect, it } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { parseMcpRegistryInput } from "../src/routes/mcp-registry.js";
import { McpRegistryStore } from "../src/lib/mcp-registry-store.js";

function memoryStore() {
  const db = new DatabaseSync(":memory:");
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
  return { db, store: new McpRegistryStore(sql) };
}

describe("MCP registry input", () => {
  const custom = {
    name: "Inventory", url: "https://internal.example.test/mcp", type: "http",
    description: "Warehouse inventory", systems: ["ERP"], data: ["Stock levels"],
  };

  it("defaults registered custom servers to workspace visibility", () => {
    expect(parseMcpRegistryInput(custom)).toMatchObject({ visibility: "workspace", systems: ["ERP"] });
    expect(parseMcpRegistryInput({ ...custom, visibility: "private" })).toMatchObject({ visibility: "private" });
  });

  it("refuses URLs that would publish credentials in the catalog", () => {
    expect(parseMcpRegistryInput({ ...custom, url: "https://user:secret@internal.example.test/mcp" })).toEqual(expect.any(String));
    expect(parseMcpRegistryInput({ ...custom, url: "https://internal.example.test/mcp?token=secret" })).toEqual(expect.any(String));
  });
});

describe("MCP registry visibility", () => {
  it("shows workspace entries to members and private entries only to their owner or admins", async () => {
    const { db, store } = memoryStore();
    try {
      await store.ensureSchema();
      const base = { name: "Inventory", url: "https://internal.example.test/mcp", type: "http" as const,
        description: "Warehouse inventory", systems: ["ERP"], data: ["Stock levels"], owner_type: "user" as const, owner_id: "alice" };
      await store.create("team-a", { ...base, visibility: "workspace" });
      await store.create("team-a", { ...base, name: "Payroll", url: "https://internal.example.test/payroll", visibility: "private" });
      await store.create("team-b", { ...base, visibility: "workspace" });
      expect((await store.list("team-a", { type: "user", id: "bob" })).map((entry) => entry.name)).toEqual(["Inventory"]);
      expect((await store.list("team-a", { type: "user", id: "alice" })).map((entry) => entry.name)).toEqual(["Inventory", "Payroll"]);
      expect((await store.list("team-a", { type: "user", id: "bob" }, true)).map((entry) => entry.name)).toEqual(["Inventory", "Payroll"]);
    } finally { db.close(); }
  });
});
