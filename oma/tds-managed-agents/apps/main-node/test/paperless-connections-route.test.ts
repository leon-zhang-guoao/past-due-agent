import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { BetterSqlite3SqlClient } from "@open-managed-agents/sql-client/adapters/better-sqlite3";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { NodeResourceAccess } from "../src/lib/resource-access.js";
import { ResourceAccessStore } from "../src/lib/resource-access-store.js";
import { PaperlessConnectionStore } from "../src/lib/paperless-connection-store.js";
import { buildPaperlessConnectionRoutes } from "../src/routes/paperless-connections.js";
import { PaperlessDocumentService } from "../src/lib/paperless-document.js";

describe("Paperless connection HTTP contract", () => {
  it("rejects management by a non-admin principal", async () => {
    const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: { type: "user"; id: string } } }>();
    app.use("*", async (c, next) => { c.set("tenant_id", "team-a"); c.set("auth_actor", { type: "user", id: "member" }); await next(); });
    app.route("/v1/paperless-connections", buildPaperlessConnectionRoutes({
      store: {} as never, credentials: {} as never, vaults: {} as never,
      context: async () => ({ role: "member" }),
      allowedOrigins: ["https://paperless.example.test"],
    }));
    const response = await app.request("/v1/paperless-connections");
    expect(response.status).toBe(403);
  });

  it("exercises typed SDK through the real route and SQL store, including health failures", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      const sql = new BetterSqlite3SqlClient({
        prepare: (query) => { const statement = db.prepare(query); return {
          run: (...args: unknown[]) => { const result = statement.run(...args as SQLInputValue[]); return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }; },
          get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
          all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
        }; },
        exec: (query) => db.exec(query),
        transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
          const run = ((...args: unknown[]) => fn(...args)) as T;
          return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
        },
      });
      const store = new PaperlessConnectionStore(sql);
      await store.ensureSchema();
      db.exec(`CREATE TABLE tenant (id TEXT PRIMARY KEY);
        INSERT INTO tenant VALUES ('team-a'), ('team-b');
        CREATE TABLE membership (tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, created_at INTEGER NOT NULL);
        INSERT INTO membership VALUES ('team-a', 'admin', 'admin', 1), ('team-b', 'foreign', 'owner', 2);
        CREATE TABLE api_keys (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT, name TEXT NOT NULL,
          prefix TEXT NOT NULL, hash TEXT NOT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER);
        INSERT INTO api_keys VALUES ('member-key', 'team-a', 'admin', 'Member Key', 'oma_', 'hash', 1, NULL);`);
      const accessStore = new ResourceAccessStore(sql);
      await accessStore.ensureSchema();
      await accessStore.setKeyRole("team-a", "member-key", "member");
      const access = new NodeResourceAccess(accessStore, sql, new InMemoryKvStore());
      let token: string | null = "secret-token";
      let credentialBinding: string | undefined;
      let version = "10";
      let taskStatus = 200;
      let addDocument = true;
      let settingsStatus = 200;
      let documentStatus = 200;
      const outbound: Array<{ url: string; auth: string | null }> = [];
      const documents = new PaperlessDocumentService({ connections: store, allowedOrigins: ["https://paperless.example.test"],
        vaults: { list: async () => [{ id: "vault-a" }] } as never,
        credentials: { get: async () => token ? { auth: { type: "static_bearer", token } } : null } as never,
        fetcher: async (input) => {
          if (documentStatus !== 200) return new Response("", { status: documentStatus, headers: { "x-api-version": "10" } });
          const path = new URL(String(input)).pathname;
          if (path === "/api/documents/") return new Response(JSON.stringify({ count: 2,
            next: "https://paperless.example.test/api/documents/?page=2&page_size=1&text=Input", previous: null,
            results: [{ id: 7, title: "Input", created: "2026-11-02", modified: "2026-11-02T00:00:00Z",
              original_file_name: "input.pdf", archive_file_name: null, __search_hit__: null,
              versions: [{ id: 12, added: "2026-11-02T00:00:00Z", version_label: null,
                checksum: "a".repeat(64), is_root: true }] }] }), { headers: { "x-api-version": "10" } });
          if (path.endsWith("/metadata/")) return new Response(JSON.stringify({ original_filename: "input.pdf",
            original_mime_type: "application/pdf", original_size: 4, original_checksum: "a".repeat(64), has_archive_version: false }),
            { headers: { "x-api-version": "10" } });
          return new Response(JSON.stringify({ id: 7, title: "Input", created: "2026-11-02", modified: "2026-11-02T00:00:00Z",
            original_file_name: "input.pdf", archive_file_name: null,
            versions: [{ id: 12, added: "2026-11-02T00:00:00Z", version_label: null, checksum: "a".repeat(64), is_root: true }] }),
            { headers: { "x-api-version": "10" } });
        } });
      const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: { type: "user" | "api_key"; id: string } } }>();
      app.use("/v1/*", async (c, next) => {
        c.set("tenant_id", c.req.header("x-active-tenant") ?? "team-a");
        c.set("auth_actor", c.req.header("x-api-key") === "member-key" ? { type: "api_key", id: "member-key" } : { type: "user", id: "admin" });
        await next();
      });
      app.route("/v1/paperless-connections", buildPaperlessConnectionRoutes({
        store, documents, context: (tenantId, actor) => access.context(tenantId, actor),
        allowedOrigins: ["https://paperless.example.test"],
        vaults: { list: async () => [{ id: "vault-a" }] } as never,
        credentials: { get: async () => token ? { auth: { type: "static_bearer", token, mcp_server_url: credentialBinding } } : null } as never,
        fetcher: async (input, init) => {
          outbound.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") });
          return new Response(String(input).includes("/api/ui_settings/")
            ? JSON.stringify({ permissions: addDocument ? ["add_document"] : [], auth_token: "other-paperless-secret" }) : "{}",
            { status: String(input).includes("/api/tasks/") ? taskStatus : String(input).includes("/api/ui_settings/") ? settingsStatus : 200,
              headers: { "x-api-version": version } });
        },
      }));
      const client = new OpenMA({ apiKey: "admin-key", baseUrl: "https://oma.example.test", fetch: ((input, init) =>
        app.fetch(new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), "x-api-key": "admin-key" } }))) as typeof fetch });
      const member = new OpenMA({ apiKey: "member-key", baseUrl: "https://oma.example.test", fetch: ((input, init) =>
        app.fetch(new Request(input, init))) as typeof fetch });
      const input = { name: "Paperless", url: "https://paperless.example.test", approved_scope: "Finance archive",
        vault_id: "vault-a", credential_id: "cred-a", allowed_principals: [
          { type: "user" as const, id: "admin" }, { type: "api_key" as const, id: "member-key" },
        ] };

      await expect(member.paperlessConnections.create(input)).rejects.toMatchObject({ status: 403 });
      const foreignTenant = new OpenMA({ apiKey: "admin-key", baseUrl: "https://oma.example.test", activeTenantId: "team-b", fetch: ((request, init) => app.fetch(new Request(request, init))) as typeof fetch });
      await expect(foreignTenant.paperlessConnections.list()).rejects.toMatchObject({ status: 403 });
      await expect(client.paperlessConnections.create({ ...input, url: "https://internal.example.test" })).rejects.toMatchObject({ status: 400 });
      credentialBinding = "https://another-service.example.test";
      await expect(client.paperlessConnections.create(input)).rejects.toMatchObject({ status: 400 });
      credentialBinding = undefined;
      const created = await client.paperlessConnections.create(input);
      expect(created.health.state).toBe("configured");
      expect((await client.paperlessConnections.listAvailable()).data).toEqual([]);
      expect((await member.paperlessConnections.listAvailable()).data).toEqual([]);
      expect(JSON.stringify(created)).not.toContain("secret-token");
      expect((await client.paperlessConnections.retrieve(created.id)).credential_id).toBe("cred-a");
      expect((await client.paperlessConnections.list()).data).toHaveLength(1);
      expect((await client.paperlessConnections.verify(created.id)).health).toMatchObject({ state: "reachable", api_version: 10, documents: true, tasks: true, publication: "granted" });
      expect(JSON.stringify(await client.paperlessConnections.retrieve(created.id))).not.toContain("other-paperless-secret");
      expect((await client.paperlessConnections.listAvailable()).data.map((entry) => entry.id)).toEqual([created.id]);
      const memberAvailable = (await member.paperlessConnections.listAvailable()).data;
      expect(memberAvailable.map((entry) => entry.id)).toEqual([created.id]);
      expect(JSON.stringify(memberAvailable)).not.toContain("credential_id");
      expect(outbound).toEqual([
        { url: "https://paperless.example.test/api/documents/?page_size=1", auth: "Token secret-token" },
        { url: "https://paperless.example.test/api/tasks/?page_size=1", auth: "Token secret-token" },
        { url: "https://paperless.example.test/api/ui_settings/", auth: "Token secret-token" },
      ]);
      const found = await member.paperlessConnections.searchDocuments(created.id, { text: "Input", page: 1, page_size: 1 });
      expect(found).toMatchObject({ count: 2, next_page: 2, previous_page: null, results: [{ id: 7, title: "Input" }] });
      expect(await member.paperlessConnections.retrieveDocument(created.id, 7, 12)).toMatchObject({
        version_id: 12, original: { filename: "input.pdf", checksum: "a".repeat(64), selectable: true }, archive: null });
      await expect(member.paperlessConnections.retrieveDocument(created.id, 7, 0)).rejects.toMatchObject({ status: 400 });
      await expect(foreignTenant.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 403 });
      db.prepare("UPDATE paperless_connections SET allowed_principals_json = ? WHERE id = ?")
        .run(JSON.stringify([{ type: "user", id: "admin" }]), created.id);
      expect((await member.paperlessConnections.listAvailable()).data).toEqual([]);
      await expect(member.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 403 });
      db.prepare("UPDATE paperless_connections SET allowed_principals_json = ? WHERE id = ?")
        .run(JSON.stringify(input.allowed_principals), created.id);
      documentStatus = 403;
      await expect(member.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 403 });
      documentStatus = 503;
      await expect(member.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 502 });
      documentStatus = 200;
      version = "11";
      expect((await client.paperlessConnections.verify(created.id)).health.state).toBe("failed");
      version = "10"; taskStatus = 403;
      expect((await client.paperlessConnections.verify(created.id)).health).toMatchObject({ documents: true, tasks: false, state: "authorized", message: "Task access failed (403)" });
      expect((await member.paperlessConnections.listAvailable()).data.map((entry) => entry.id)).toEqual([created.id]);
      taskStatus = 200; addDocument = false;
      expect((await client.paperlessConnections.verify(created.id)).health).toMatchObject({ tasks: true, publication: "denied", state: "authorized", message: "Document upload permission denied" });
      expect((await client.paperlessConnections.listAvailable()).data.map((entry) => entry.id)).toEqual([created.id]);
      settingsStatus = 403;
      expect((await client.paperlessConnections.verify(created.id)).health).toMatchObject({ publication: "unknown", state: "authorized", message: "Publication permission unavailable (403)" });
      token = null;
      expect((await client.paperlessConnections.verify(created.id)).health.message).toBe("Credential revoked or unavailable");
      expect((await member.paperlessConnections.listAvailable()).data).toEqual([]);
      await expect(member.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 403 });
      token = "new-secret-token";
      expect((await client.paperlessConnections.update(created.id, { ...input, name: "Updated" })).name).toBe("Updated");
      expect((await client.paperlessConnections.disable(created.id)).enabled).toBe(false);
      expect((await client.paperlessConnections.listAvailable()).data).toEqual([]);
      await expect(member.paperlessConnections.searchDocuments(created.id)).rejects.toMatchObject({ status: 403 });
      await expect(client.paperlessConnections.verify(created.id)).rejects.toMatchObject({ status: 409 });
    } finally { db.close(); }
  });

  it.skipIf(!process.env.PAPERLESS_TEST_TOKEN_FILE)("probes an isolated Paperless instance through the SDK and Node route", async () => {
    const token = readFileSync(process.env.PAPERLESS_TEST_TOKEN_FILE!, "utf8").trim();
    const origin = process.env.PAPERLESS_TEST_ORIGIN ?? "http://127.0.0.1:18000";
    const db = new DatabaseSync(":memory:");
    try {
      const sql = new BetterSqlite3SqlClient({
        prepare: (query) => { const statement = db.prepare(query); return {
          run: (...args: unknown[]) => { const result = statement.run(...args as SQLInputValue[]); return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid }; },
          get: (...args: unknown[]) => statement.get(...args as SQLInputValue[]),
          all: (...args: unknown[]) => statement.all(...args as SQLInputValue[]),
        }; },
        exec: (query) => db.exec(query),
        transaction: <T extends (...args: unknown[]) => unknown>(fn: T) => {
          const run = ((...args: unknown[]) => fn(...args)) as T;
          return Object.assign(run, { deferred: run, immediate: run, exclusive: run });
        },
      });
      const store = new PaperlessConnectionStore(sql);
      await store.ensureSchema();
      const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: { type: "user"; id: string } } }>();
      app.use("/v1/*", async (c, next) => { c.set("tenant_id", "isolated"); c.set("auth_actor", { type: "user", id: "admin" }); await next(); });
      app.route("/v1/paperless-connections", buildPaperlessConnectionRoutes({
        store, context: async () => ({ role: "admin" }), allowedOrigins: [origin],
        vaults: { list: async () => [{ id: "isolated-vault" }] } as never,
        credentials: { get: async () => ({ auth: { type: "static_bearer", token } }) } as never,
        documents: new PaperlessDocumentService({ connections: store, allowedOrigins: [origin],
          vaults: { list: async () => [{ id: "isolated-vault" }] } as never,
          credentials: { get: async () => ({ auth: { type: "static_bearer", token } }) } as never }),
      }));
      const client = new OpenMA({ apiKey: "isolated", baseUrl: "https://oma.example.test",
        fetch: ((input, init) => app.fetch(new Request(input, init))) as typeof fetch });
      const created = await client.paperlessConnections.create({ name: "Isolated Paperless", url: origin,
        approved_scope: "Isolated test only", vault_id: "isolated-vault", credential_id: "isolated-token", allowed_principals: [{ type: "user", id: "admin" }] });
      const verified = await client.paperlessConnections.verify(created.id);
      expect(verified.health).toMatchObject({ state: "reachable", api_version: 10, documents: true, tasks: true, publication: "granted" });
      expect(verified.health.server_version).toMatch(/^\d+\./);
      expect(JSON.stringify(verified)).not.toContain(token);
      const page = await client.paperlessConnections.searchDocuments(created.id, { text: "OMA", page: 1, page_size: 1 });
      expect(page.count).toBeGreaterThanOrEqual(2);
      expect(page).toMatchObject({ next_page: 2, previous_page: null });
      expect(page.results).toHaveLength(1);
      const second = await client.paperlessConnections.searchDocuments(created.id, { text: "OMA", page: 2, page_size: 1 });
      expect(second).toMatchObject({ count: page.count, previous_page: 1 });
      expect(second.results).toHaveLength(1);
      expect(second.results[0]!.id).not.toBe(page.results[0]!.id);
      const detail = await client.paperlessConnections.retrieveDocument(created.id, 2, 2);
      expect(detail).toMatchObject({ version_id: 2,
        original: { size_bytes: 593, checksum: "f92f9f17eb3edf06e8ec1991935dee94a7f9d8ecaf49805956f06d75ca2908ba", selectable: true },
        archive: { size_bytes: 8361, selectable: true } });
    } finally { db.close(); }
  });
});
