import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import { LocalFsBlobStore } from "@open-managed-agents/blob-store/adapters/local-fs";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { createBetterSqlite3SqlClient } from "@open-managed-agents/sql-client";
import { OpenMA } from "../../../packages/sdk/src/index";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";
import { NodeArtifactLibrary } from "../src/lib/node-artifact-library";
import { SessionOutputPreview } from "../src/lib/session-output-preview";
import { NodeResourceAccess } from "../src/lib/resource-access";
import { NodeSessionBranchBaselineStore } from "../src/lib/node-session-branch-baseline";
import { ResourceAccessStore } from "../src/lib/resource-access-store";
import { buildArtifactRoutes } from "../src/routes/artifacts";

describe("saved Artifact REST and SDK contract", () => {
  let root = "";
  afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); root = ""; });

  it("authorizes save, preview and download, then serves the immutable snapshot after source removal", async () => {
    root = await mkdtemp(join(tmpdir(), "oma-saved-artifact-"));
    const sql = await createBetterSqlite3SqlClient(":memory:");
    await sql.exec(`
      CREATE TABLE tenant (id TEXT PRIMARY KEY);
      INSERT INTO tenant VALUES ('tenant-1'), ('tenant-2');
      CREATE TABLE membership (tenant_id TEXT, user_id TEXT, role TEXT);
      INSERT INTO membership VALUES ('tenant-1', 'owner', 'member'), ('tenant-1', 'viewer', 'member'), ('tenant-1', 'admin', 'admin'), ('tenant-2', 'other', 'owner');
      CREATE TABLE sessions (id TEXT, tenant_id TEXT, created_by_type TEXT, created_by_id TEXT);
      INSERT INTO sessions VALUES ('session-123', 'tenant-1', 'user', 'owner');
    `);
    const accessStore = new ResourceAccessStore(sql, new InMemoryKvStore());
    await accessStore.ensureSchema();
    await accessStore.setMode("tenant-1", "enforce");
    const access = new NodeResourceAccess(accessStore, sql, new InMemoryKvStore());
    const outputRoot = join(root, "outputs");
    const collected = new NodeSessionArtifactStore(outputRoot);
    const library = new NodeArtifactLibrary(sql, new LocalFsBlobStore({ baseDir: join(root, "files") }), collected);
    await library.ensureSchema();
    const session = { id: "session-123", tenant_id: "tenant-1", title: "Research report", agent_id: "agent-1", agent_snapshot: { version: 7 } } as SessionRow;
    const preview = new SessionOutputPreview("https://oma.example.test");
    const app = new Hono<{ Variables: { tenant_id: string; auth_actor?: AuthActor } }>();
    app.use("*", async (c, next) => {
      const principal = c.req.header("x-api-key") ?? "anonymous";
      c.set("tenant_id", principal === "other" ? "tenant-2" : "tenant-1");
      c.set("auth_actor", { type: "user", id: principal, name: principal, email: null });
      await next();
    });
    app.use("/v1/*", access.middleware());
    app.use("/__artifact-preview/*", (c) => preview.dispatch(c.req.raw));
    app.route("/v1", buildArtifactRoutes({
      library,
      preview,
      getReadableSession: async (tenantId, sessionId) => tenantId === session.tenant_id && sessionId === session.id ? session : null,
      accessContext: (tenantId, actor) => access.context(tenantId, actor),
    }));

    const sdk = (apiKey: string) => new OpenMA({
      apiKey,
      baseUrl: "https://oma.example.test",
      activeTenantId: apiKey === "other" ? "tenant-2" : "tenant-1",
      fetch: (input, init) => app.fetch(new Request(input, init)),
      maxRetries: 0,
    });
    const owner = sdk("owner");
    const viewer = sdk("viewer");
    const admin = sdk("admin");
    const foreign = sdk("other");
    const scope = { tenantId: "tenant-1", sessionId: session.id, environmentId: "env", workId: "site", sandboxId: "sandbox", generation: 1 };
    const bytes = zipSync({
      "index.html": strToU8('<link rel="stylesheet" href="assets/style.css"><script type="module" src="assets/app.js"></script><h1 id="value">Loading</h1>'),
      "assets/style.css": strToU8("h1 { color: rgb(11, 85, 125); }"),
      "assets/data.json": strToU8('{"value":42}'),
      "assets/app.js": strToU8('const data = await fetch(new URL("./data.json", import.meta.url)).then(r => r.json()); document.querySelector("#value").textContent = `Saved ${data.value}`;'),
    });
    await collected.begin({ ...scope, relativePath: "site.zip", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    await collected.append(scope, 0, bytes);
    const source = await collected.complete(scope);

    await expect(viewer.artifacts.save(session.id, source.id)).rejects.toMatchObject({ status: 404 });
    const [saved, retry] = await Promise.all([owner.artifacts.save(session.id, source.id), owner.artifacts.save(session.id, source.id)]);
    expect(saved).toEqual(retry);
    expect(saved).toMatchObject({ kind: "bundle", filename: "site.zip", source_session_id: session.id, source_session_title: session.title });
    expect((await owner.artifacts.list({ q: saved.id })).data).toMatchObject([saved]);
    expect((await owner.artifacts.listUsable({ q: saved.id })).data).toMatchObject([saved]);
    expect((await viewer.artifacts.listUsable({ q: saved.id })).data).toEqual([]);
    const ownerScope = await access.context("tenant-1", { type: "user", id: "owner" });
    const viewerScope = await access.context("tenant-1", { type: "user", id: "viewer" });
    expect(ownerScope && await library.readForUse(ownerScope, saved.id)).toMatchObject({ artifact: { id: saved.id } });
    expect(viewerScope && await library.readForUse(viewerScope, saved.id)).toBeNull();
    expect(ownerScope && await library.readForUse(ownerScope, "art_" + "f".repeat(64))).toBeNull();
    const baseline = new NodeSessionBranchBaselineStore(outputRoot, collected);
    const bundleUse = ownerScope && await library.readForUse(ownerScope, saved.id);
    expect(bundleUse).toBeTruthy();
    const bundleBytes = new Uint8Array(await new Response(bundleUse!.blob.body).arrayBuffer());
    await baseline.snapshotSaved({ tenantId: "tenant-1", branchSessionId: "branch-from-bundle", artifactId: saved.id, filename: saved.filename, bytes: bundleBytes });
    expect((await baseline.read("tenant-1", "branch-from-bundle")).map(({ path }) => path)).toContain("assets/app.js");
    expect((await owner.artifacts.download(saved.id).then((response) => response.arrayBuffer()))).toEqual(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));

    const otherBytes = zipSync({
      "index.html": strToU8('<h1>Second saved site</h1>'),
      "private/other.json": strToU8('{"private":true}'),
    });
    const otherScope = { ...scope, workId: "preview-other", relativePath: "other.zip" };
    await collected.begin({ ...otherScope, size: otherBytes.length, sha256: createHash("sha256").update(otherBytes).digest("hex") });
    await collected.append(otherScope, 0, otherBytes);
    const otherSource = await collected.complete(otherScope);
    const otherSaved = await owner.artifacts.save(session.id, otherSource.id);

    const single = new TextEncoder().encode("saved standalone file");
    const singleScope = { ...scope, workId: "saved-single", relativePath: "main.py" };
    await collected.begin({ ...singleScope, size: single.length, sha256: createHash("sha256").update(single).digest("hex") });
    await collected.append(singleScope, 0, single);
    const singleSource = await collected.complete(singleScope);
    const savedSingle = await owner.artifacts.save(session.id, singleSource.id);
    const singleUse = ownerScope && await library.readForUse(ownerScope, savedSingle.id);
    expect(singleUse).toBeTruthy();
    await baseline.snapshotSaved({ tenantId: "tenant-1", branchSessionId: "branch-from-single", artifactId: savedSingle.id,
      filename: savedSingle.filename, bytes: new Uint8Array(await new Response(singleUse!.blob.body).arrayBuffer()) });
    expect(new TextDecoder().decode(Buffer.from((await baseline.read("tenant-1", "branch-from-single"))[0]!.content, "base64"))).toBe("saved standalone file");

    await expect(viewer.artifacts.preview(saved.id)).rejects.toMatchObject({ status: 404 });
    await expect(foreign.artifacts.preview(saved.id)).rejects.toMatchObject({ status: 404 });
    const grant = await owner.artifacts.preview(saved.id);
    const otherGrant = await owner.artifacts.preview(otherSaved.id);
    expect(new URL(grant.url).origin).toBe("https://oma.example.test");
    const page = await app.fetch(new Request(grant.url));
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Artifact content");
    const asset = await app.fetch(new Request(new URL("file/assets/app.js", grant.url)));
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("data.json");
    expect((await app.fetch(new Request(new URL("file/assets/missing.js", grant.url)))).status).toBe(404);
    expect((await app.fetch(new Request(new URL("file/private/other.json", grant.url)))).status).toBe(404);
    expect((await app.fetch(new Request(new URL("file/private/other.json", otherGrant.url)))).status).toBe(200);

    // Source execution storage can be reclaimed after the immutable save.
    await rm(outputRoot, { recursive: true, force: true });
    await sql.prepare("DELETE FROM sessions WHERE id = ?").bind(session.id).run();
    expect((await owner.artifacts.preview(saved.id)).url).toBeTruthy();
    expect(new Uint8Array(await (await owner.artifacts.download(saved.id)).arrayBuffer())).toEqual(bytes);
    expect((await owner.artifacts.list({ q: saved.id })).data).toMatchObject([saved]);
    expect((await admin.artifacts.preview(saved.id)).url).toBeTruthy();
  });
});
