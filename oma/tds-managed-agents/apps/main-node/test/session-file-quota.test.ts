import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { Hono } from "hono";
import { Client } from "../../../packages/sdk/src/client.js";
import { FilesResource } from "../../../packages/sdk/src/resources/files.js";
import { createInMemoryFileService } from "@open-managed-agents/files-store/test-fakes";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { SessionFileInputStore } from "../src/lib/session-file-input-store.js";
import { SessionFileQuotaService } from "../src/lib/session-file-quota-service.js";
import { buildNodeFileRoutes } from "../src/routes/files.js";

function sqliteClient(db: DatabaseSync): BetterSqlite3SqlClient {
  return new BetterSqlite3SqlClient({
    prepare: (query) => {
      const statement = db.prepare(query);
      return {
        run: (...params: unknown[]) => {
          const result = statement.run(...params as SQLInputValue[]);
          return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
        },
        get: (...params: unknown[]) => statement.get(...params as SQLInputValue[]),
        all: (...params: unknown[]) => statement.all(...params as SQLInputValue[]),
      };
    },
    exec: (query) => { db.exec(query); },
    transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
      const run = ((...args: unknown[]) => {
        db.exec("BEGIN");
        try { const result = fn(...args); db.exec("COMMIT"); return result; }
        catch (error) { db.exec("ROLLBACK"); throw error; }
      }) as T;
      return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
    },
  });
}

describe("Session file input quota", () => {
  let db: DatabaseSync | undefined;
  afterEach(() => { db?.close(); db = undefined; });

  it("counts uploaded inputs and bound workspace files, but excludes unbound Session outputs", async () => {
    db = new DatabaseSync(":memory:");
    const sql = sqliteClient(db);
    db.exec("CREATE TABLE session_events (session_id TEXT, type TEXT, data TEXT)");
    const inputs = new SessionFileInputStore(sql);
    await inputs.ensureSchema();
    const { service: files } = createInMemoryFileService();
    const resources: Array<{ id: string; resource: { type: string; file_id?: string } }> = [];
    const sessions = {
      get: async ({ sessionId }: { sessionId: string }) => sessionId === "sess-1" ? ({ id: sessionId }) : null,
      listResources: async () => resources,
    };
    const quota = new SessionFileQuotaService({ files, sessions: sessions as never, inputs, sql });
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/v1/files", buildNodeFileRoutes({
      files,
      blobs: { put: async () => undefined, delete: async () => undefined },
      validateSessionInput: ({ tenantId, sessionId, fileId, sizeBytes }) => quota.validateAddition({ tenantId, sessionId, fileId, sizeBytes }),
      recordSessionInput: (input) => inputs.record(input),
      authorizeFile: async () => true,
    }));
    const sdkFiles = new FilesResource(new Client({ apiKey: "test", baseUrl: "http://oma.test", fetch: (input, init) => app.request(input as string, init) }));

    const uploaded = await sdkFiles.create({ file: new Blob(["abc"], { type: "text/plain" }), filename: "input.txt", scope_id: "sess-1" });
    const output = await files.create({ id: "file-output", tenantId: "tenant-1", sessionId: "sess-1", filename: "result.txt", mediaType: "text/plain", sizeBytes: 7, r2Key: "tenant-1/file-output" });
    const workspaceInput = await files.create({ id: "file-workspace", tenantId: "tenant-1", filename: "workspace.txt", mediaType: "text/plain", sizeBytes: 5, r2Key: "tenant-1/file-workspace" });

    expect(await quota.quota("tenant-1", "sess-1")).toMatchObject({ files_count: 1, total_bytes: 3, max_files: 25, max_file_bytes: 10 * 1024 * 1024, max_total_bytes: 150 * 1024 * 1024 });
    expect(await quota.validateAddition({ tenantId: "tenant-1", sessionId: "sess-1", fileId: output.id, sizeBytes: output.size_bytes })).toBeNull();
    resources.push({ id: "binding-1", resource: { type: "file", file_id: workspaceInput.id } });
    expect(await quota.quota("tenant-1", "sess-1")).toMatchObject({ files_count: 2, total_bytes: 8 });
    expect(uploaded.id).toBeTruthy();
  });

  it("rejects files that exceed the per-file, file-count, or aggregate limits", async () => {
    db = new DatabaseSync(":memory:");
    const sql = sqliteClient(db);
    db.exec("CREATE TABLE session_events (session_id TEXT, type TEXT, data TEXT)");
    const inputs = new SessionFileInputStore(sql);
    await inputs.ensureSchema();
    const { service: files } = createInMemoryFileService();
    const sessions = { get: async () => ({ id: "sess-1" }), listResources: async () => [] };
    const quota = new SessionFileQuotaService({ files, sessions: sessions as never, inputs, sql });
    await expect(quota.validateAddition({ tenantId: "tenant-1", sessionId: "sess-1", fileId: "large", sizeBytes: 10 * 1024 * 1024 + 1 })).resolves.toContain("10 MiB");

    for (let index = 0; index < 25; index++) {
      const id = `input-${index}`;
      await files.create({ id, tenantId: "tenant-1", filename: `${id}.txt`, mediaType: "text/plain", sizeBytes: 1, r2Key: id });
      await inputs.record({ tenantId: "tenant-1", sessionId: "sess-1", fileId: id, sizeBytes: 1 });
    }
    await expect(quota.validateAddition({ tenantId: "tenant-1", sessionId: "sess-1", fileId: "twenty-six", sizeBytes: 1 })).resolves.toContain("25 files");

    await sql.prepare("DELETE FROM session_file_inputs WHERE tenant_id = ? AND session_id = ?").bind("tenant-1", "sess-1").run();
    await files.create({ id: "large-total", tenantId: "tenant-1", filename: "large.bin", mediaType: "application/octet-stream", sizeBytes: 150 * 1024 * 1024, r2Key: "large-total" });
    await inputs.record({ tenantId: "tenant-1", sessionId: "sess-1", fileId: "large-total", sizeBytes: 150 * 1024 * 1024 });
    await expect(quota.validateAddition({ tenantId: "tenant-1", sessionId: "sess-1", fileId: "one-byte", sizeBytes: 1 })).resolves.toContain("150 MiB");
  });
});
