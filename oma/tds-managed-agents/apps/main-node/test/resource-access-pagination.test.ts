import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { drizzle as sqliteDrizzle } from "drizzle-orm/sqlite-proxy";
import { drizzle as pgDrizzle } from "drizzle-orm/pg-proxy";
import type { OmaDb } from "@open-managed-agents/db-schema";
import { SqlAgentRepo } from "../../../packages/agents-store/src/adapters/sql-agent-repo";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes";
import { AgentService } from "../../../packages/agents-store/src/service";
import { SqlSessionRepo } from "../../../packages/sessions-store/src/adapters/sql-session-repo";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes";
import { SessionService } from "../../../packages/sessions-store/src/service";
import { SqlFileRepo } from "../../../packages/files-store/src/adapters/sql-file-repo";
import { InMemoryFileRepo } from "../../../packages/files-store/src/test-fakes";
import { FileService } from "../../../packages/files-store/src/service";

const d1 = new DatabaseSync(":memory:");
afterAll(() => d1.close());
const execute = async (query: string, params: unknown[], method: string) => {
  const statement = d1.prepare(query);
  if (method === "run") { statement.run(...params as never[]); return { rows: [] }; }
  statement.setReturnArrays(true);
  return { rows: (method === "get" ? statement.get(...params as never[]) : statement.all(...params as never[])) as unknown[] };
};
const drizzle = (_db: DatabaseSync): OmaDb => sqliteDrizzle(execute, async queries => {
  d1.exec("BEGIN");
  try {
    const result = [];
    for (const query of queries) result.push(await execute(query.sql, query.params, query.method));
    d1.exec("COMMIT");
    return result;
  } catch (error) { d1.exec("ROLLBACK"); throw error; }
}) as unknown as OmaDb;
beforeAll(async () => {
  for (const statement of [
    `CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT, config TEXT, version INTEGER, created_at INTEGER, updated_at INTEGER, archived_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS agent_versions (agent_id TEXT, tenant_id TEXT, version INTEGER, snapshot TEXT, created_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT, agent_id TEXT, environment_id TEXT, title TEXT, status TEXT, vault_ids TEXT, agent_snapshot TEXT, environment_snapshot TEXT, metadata TEXT, created_at INTEGER, updated_at INTEGER, archived_at INTEGER, turn_id TEXT, turn_started_at INTEGER, terminated_at INTEGER)`,
    `CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT, session_id TEXT, scope TEXT, filename TEXT, media_type TEXT, size_bytes INTEGER, downloadable INTEGER, r2_key TEXT, created_at INTEGER)`,
  ]) await d1.prepare(statement).run();
});

for (const backend of ["memory", "sqlite"] as const) {
  for (const kind of ["agents", "sessions"] as const) {
    describe(`${kind} authorization pagination (${backend})`, () => {
      it("scopes before pagination and counts, retains filters, and rejects hidden cursors", async () => {
        const db = drizzle(d1);
        const repo = kind === "agents"
          ? backend === "memory" ? new InMemoryAgentRepo() : new SqlAgentRepo(db)
          : backend === "memory" ? new InMemorySessionRepo() : new SqlSessionRepo(db);
        const tenantId = `${kind}-${backend}`;
        const ids = Array.from({ length: 124 }, (_, i) => `${tenantId}-${String(i).padStart(3, "0")}`);
        for (const [i, id] of ids.entries()) {
          const createdAt = Math.floor(i / 4) * 1000;
          if (kind === "agents") {
            await (repo as InMemoryAgentRepo).insert({ id, tenantId, createdAt,
              config: { id, name: i % 4 === 0 ? "match" : "other", model: "test", system: "", tools: [], version: 1, created_at: new Date(createdAt).toISOString() } });
          } else {
            await (repo as InMemorySessionRepo).insertWithResources({ id, tenantId, createdAt,
              agentId: i % 4 === 0 ? "agent-a" : "agent-b", environmentId: "env", title: "match", status: "idle",
              vaultIds: null, agentSnapshot: null, environmentSnapshot: null, metadata: null, createdByType: "user", createdById: "user" }, []);
          }
        }
        const service = kind === "agents"
          ? new AgentService({ repo: repo as InMemoryAgentRepo })
          : new SessionService({ repo: repo as InMemorySessionRepo });
        const permittedIds = ids.filter((_, i) => i % 2 === 0);
        // Add enough nonexistent IDs to exercise multiple bounded queries, plus duplicates and SQL syntax.
        const scope = [...permittedIds, ...Array.from({ length: 1100 }, (_, i) => `absent-${i}`), ...permittedIds, "') OR 1=1 --"];
        const expected = [...permittedIds].reverse();
        const seen: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await service.listPage({ tenantId, permittedIds: scope, limit: 7, cursor });
          seen.push(...page.items.map((r) => r.id));
          cursor = page.nextCursor;
          expect(seen.length).toBeLessThanOrEqual(expected.length);
        } while (cursor);
        expect(seen).toEqual(expected);
        if (service instanceof SessionService) {
          expect((await service.list({ tenantId, permittedIds: scope, limit: 3 })).map((r) => r.id)).toEqual(expected.slice(0, 3));
          expect((await service.list({ tenantId, permittedIds: scope, limit: 3, order: "asc" })).map((r) => r.id)).toEqual(permittedIds.slice(0, 3));
        }
        expect(await service.listPage({ tenantId, permittedIds: [], limit: 2 })).toEqual({ items: [] });
        expect(await service.list({ tenantId, permittedIds: [] })).toEqual([]);
        expect(await service.count({ tenantId, permittedIds: [] })).toBe(0);
        expect(await service.count({ tenantId, permittedIds: scope })).toBe(62);
        expect(await service.count({ tenantId })).toBe(124);
        expect(await service.count({ tenantId: "another-tenant", permittedIds: scope })).toBe(0);
        expect((await service.list({ tenantId, permittedIds: [ids[0]] })).map((r) => r.id)).toEqual([ids[0]]);
        expect(await service.count({ tenantId, permittedIds: Array(1100).fill(ids[0]) })).toBe(1);
        const unscoped = await service.listPage({ tenantId, limit: 1 });
        expect(unscoped.items[0].id).toBe(ids[123]);
        expect(await service.listPage({ tenantId, permittedIds: scope, cursor: unscoped.nextCursor })).toEqual({ items: [] });
        expect(await repo.listPage(tenantId, { includeArchived: false, permittedIds: scope, limit: 1, after: { id: ids[123], createdAt: 30000 } })).toEqual({ items: [], hasMore: false });
        const filter = kind === "agents" ? { q: "match" } : { agentId: "agent-a" };
        const filtered = await service.listPage({ tenantId, permittedIds: scope, limit: 200, ...filter });
        expect(filtered.items.map((r) => r.id)).toEqual(ids.filter((_, i) => i % 4 === 0).reverse());
        if (service instanceof AgentService) {
          const targetId = ids[12]!;
          const byId = await service.listPage({ tenantId, permittedIds: scope, limit: 20, q: targetId });
          expect(byId.items.map((r) => r.id)).toEqual([targetId]);
        }
        await repo.archive(tenantId, ids[0], 100000);
        expect(await service.count({ tenantId, permittedIds: scope })).toBe(61);
        expect(await service.count({ tenantId, permittedIds: scope, includeArchived: true })).toBe(62);
      });
    });
  }

  it(`files scope before limits and both cursor directions (${backend})`, async () => {
    const repo = backend === "memory" ? new InMemoryFileRepo() : new SqlFileRepo(drizzle(d1));
    const tenantId = `files-${backend}`;
    const service = new FileService({ repo, clock: { nowMs: () => 1000 } });
    const ids = Array.from({ length: 124 }, (_, i) => `${tenantId}-${String(i).padStart(3, "0")}`);
    for (const [i, id] of ids.entries()) await service.create({ id, tenantId, sessionId: i % 4 === 0 ? "session-a" : undefined,
      filename: i % 20 === 0 ? `Target-${i}%.csv` : "test", mediaType: "text/plain", sizeBytes: 1, r2Key: id });
    const permittedIds = ids.filter((_, i) => i % 2 === 0);
    const scope = [...permittedIds, ...Array.from({ length: 1100 }, (_, i) => `absent-${i}`), ...permittedIds, "') OR 1=1 --"];
    for (const order of ["asc", "desc"] as const) {
      const expected = order === "asc" ? permittedIds : [...permittedIds].reverse();
      const seen: string[] = [];
      let beforeId: string | undefined;
      while (true) {
        const page = await service.list({ tenantId, permittedIds: scope, order, beforeId, limit: 7 });
        if (!page.length) break;
        seen.push(...page.map((r) => r.id));
        expect(seen.length).toBeLessThanOrEqual(expected.length);
        beforeId = page.at(-1)!.id;
      }
      expect(seen).toEqual(expected);
      const previous = await service.list({ tenantId, permittedIds: scope, order, afterId: expected[7], limit: 7 });
      expect(previous.map((r) => r.id)).toEqual(expected.slice(0, 7));
    }
    expect(await service.list({ tenantId, permittedIds: [] })).toEqual([]);
    expect((await service.list({ tenantId, limit: 1 }))[0].id).toBe(ids[123]);
    const expectedSearch = ids.filter((_, i) => i % 20 === 0).reverse();
    const firstSearchPage = await service.list({ tenantId, filenameQuery: "TARGET", order: "desc", limit: 2 });
    expect(firstSearchPage.map((r) => r.id)).toEqual(expectedSearch.slice(0, 2));
    const secondSearchPage = await service.list({ tenantId, filenameQuery: "target", order: "desc", limit: 2, beforeId: firstSearchPage.at(-1)!.id });
    expect(secondSearchPage.map((r) => r.id)).toEqual(expectedSearch.slice(2, 4));
    expect((await service.list({ tenantId, filenameQuery: "target-100%", limit: 10 })).map((r) => r.id)).toEqual([ids[100]]);
    expect(await service.list({ tenantId, filenameQuery: "target-1%0", limit: 10 })).toEqual([]);
    expect(await service.list({ tenantId, permittedIds: scope.filter((id) => id !== ids[100]), filenameQuery: "target-100%", limit: 10 })).toEqual([]);
    expect(await service.list({ tenantId, permittedIds: scope, beforeId: ids[123] })).toEqual([]);
    expect(await service.list({ tenantId, permittedIds: scope, afterId: ids[123] })).toEqual([]);
    expect(await repo.list(tenantId, { permittedIds: scope, before: { id: ids[123], createdAt: 1000 }, order: "desc", limit: 1 })).toEqual([]);
    expect(await service.list({ tenantId: "another-tenant", permittedIds: scope })).toEqual([]);
    expect((await service.list({ tenantId, permittedIds: scope, sessionId: "session-a", limit: 200 })).map((r) => r.id)).toEqual(ids.filter((_, i) => i % 4 === 0).reverse());
    expect((await service.list({ tenantId, permittedIds: scope, scope: "tenant", limit: 200 })).map((r) => r.id)).toEqual(ids.filter((_, i) => i % 4 === 2).reverse());
    expect((await service.list({ tenantId, permittedIds: Array(1100).fill(ids[0]) })).map((r) => r.id)).toEqual([ids[0]]);
  });
}

it("PostgreSQL binds permitted IDs in bounded IN predicates before LIMIT", async () => {
  const queries: { query: string; params: unknown[] }[] = [];
  const db = pgDrizzle(async (query, params) => { queries.push({ query, params }); return { rows: [] }; }) as unknown as OmaDb;
  const permittedIds = Array.from({ length: 1100 }, (_, i) => `id-${i}`);
  permittedIds[0] = "') OR 1=1 --";
  for (const repo of [new SqlAgentRepo(db), new SqlSessionRepo(db)]) {
    await repo.listPage("tenant", { includeArchived: false, limit: 3, permittedIds });
    await repo.count("tenant", { includeArchived: false, permittedIds });
  }
  await new SqlFileRepo(db).list("tenant", { order: "desc", limit: 3, permittedIds });
  expect(queries.length).toBe(110);
  for (const { query, params } of queries) {
    expect(query).toContain(" in (");
    expect(query).not.toContain(permittedIds[0]);
    expect(params.length).toBeLessThan(60);
    if (query.includes("limit")) expect(query.indexOf(" in (")).toBeLessThan(query.indexOf("limit"));
  }
  expect(queries.some(({ params }) => params.includes(permittedIds[0]))).toBe(true);
});
