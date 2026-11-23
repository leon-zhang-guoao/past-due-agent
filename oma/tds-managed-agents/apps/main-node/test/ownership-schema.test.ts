import { afterEach, describe, expect, it } from "vitest";
import { bootstrapTestDb, type TestDb } from "./_helpers/bootstrap-test-db.js";

describe("ownership schema", () => {
  let db: TestDb | undefined;

  afterEach(() => db?.cleanup());

  it("adds creator ownership fields and tenant-owner indexes to collaborative resources", async () => {
    db = await bootstrapTestDb();

    const tables = [
      ["agents", "idx_agents_tenant_creator"],
      ["sessions", "idx_sessions_tenant_creator"],
      ["memory_stores", "idx_memory_stores_tenant_creator"],
      ["memories", "idx_memories_tenant_creator"],
      ["files", "idx_files_tenant_creator"],
    ] as const;

    for (const [table, ownershipIndex] of tables) {
      const columns = await db.sql.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
      expect(columns.results?.map((column) => column.name)).toEqual(
        expect.arrayContaining(["created_by_type", "created_by_id"]),
      );

      const indexes = await db.sql.prepare(`PRAGMA index_list(${table})`).all<{ name: string }>();
      expect(indexes.results?.map((index) => index.name)).toContain(ownershipIndex);
    }
  });
});
