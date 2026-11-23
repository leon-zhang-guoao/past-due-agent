import { Hono, type Context } from "hono";
import { toFileRecord, type FileService } from "@open-managed-agents/files-store";
import type { BlobStore } from "@open-managed-agents/blob-store";
import { fileR2Key, generateFileId } from "@open-managed-agents/shared";
import { SESSION_FILE_LIMITS } from "@open-managed-agents/api-types";

type Vars = { tenant_id: string; auth_actor?: { type: "user" | "api_key"; id: string } };

export function buildNodeFileRoutes(deps: {
  files: FileService;
  blobs: BlobStore;
  validateSessionInput?: (input: { tenantId: string; sessionId: string; fileId: string; sizeBytes: number }) => Promise<string | null>;
  recordSessionInput?: (input: { tenantId: string; sessionId: string; fileId: string; sizeBytes: number }) => Promise<void>;
  permittedIds?: (context: Context) => Promise<string[] | undefined>;
  authorizeFile: (input: {
    tenantId: string;
    actor?: { type: "user" | "api_key"; id: string };
    createdBy: { type: string; id: string };
  }) => Promise<boolean>;
}) {
  const app = new Hono<{ Variables: Vars }>();

  app.post("/", async (c) => {
    const tenantId = c.var.tenant_id;
    let filename: string;
    let mediaType: string;
    let bytes: Uint8Array;
    let sessionId: string | undefined;
    let downloadable = false;
    const contentType = c.req.header("content-type") || "";

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;
      if (!file) return c.json({ error: "file field is required in multipart upload" }, 400);
      const scope = formData.get("scope_id");
      if (typeof scope === "string") sessionId = scope;
      if (sessionId && file.size > SESSION_FILE_LIMITS.maxFileBytes) {
        return c.json({ error: "Session files must be 10 MiB or smaller" }, 413);
      }
      filename = file.name;
      mediaType = file.type || "application/octet-stream";
      bytes = new Uint8Array(await file.arrayBuffer());
      const downloadableField = formData.get("downloadable");
      if (typeof downloadableField === "string") downloadable = downloadableField === "true" || downloadableField === "1";
    } else {
      const body = await c.req.json<{
        filename: string; content: string; media_type?: string; scope_id?: string;
        encoding?: "base64" | "utf8"; downloadable?: boolean;
      }>();
      if (!body.filename || body.content === undefined || body.content === null) {
        return c.json({ error: "filename and content are required" }, 400);
      }
      filename = body.filename;
      mediaType = body.media_type || "application/octet-stream";
      sessionId = body.scope_id;
      downloadable = body.downloadable === true;
      const encoding = body.encoding || (mediaType.startsWith("text/") ? "utf8" : "base64");
      if (encoding === "base64") {
        const binary = atob(body.content);
        bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      } else {
        bytes = new TextEncoder().encode(body.content);
      }
    }

    if (sessionId && bytes.byteLength > SESSION_FILE_LIMITS.maxFileBytes) {
      return c.json({ error: "Session files must be 10 MiB or smaller" }, 413);
    }
    const id = generateFileId();
    if (sessionId && deps.validateSessionInput) {
      const limitError = await deps.validateSessionInput({ tenantId, sessionId, fileId: id, sizeBytes: bytes.byteLength });
      if (limitError) return c.json({ error: limitError }, 400);
    }

    const r2Key = fileR2Key(tenantId, id);
    await deps.blobs.put(r2Key, bytes);
    try {
      const row = await deps.files.create({
        id, tenantId, createdBy: c.var.auth_actor ?? { type: "system", id: "legacy" }, sessionId,
        filename, mediaType, sizeBytes: bytes.byteLength, r2Key, downloadable,
      });
      if (sessionId && deps.recordSessionInput) {
        await deps.recordSessionInput({ tenantId, sessionId, fileId: id, sizeBytes: bytes.byteLength });
      }
      return c.json(toFileRecord(row), 201);
    } catch (error) {
      await deps.files.delete({ tenantId, fileId: id }).catch(() => undefined);
      await deps.blobs.delete(r2Key).catch(() => undefined);
      throw error;
    }
  });

  app.get("/", async (c) => {
    const scope = c.req.query("scope");
    if (scope !== undefined && scope !== "workspace") {
      return c.json({ error: "scope must be workspace" }, 400);
    }
    const limitParam = c.req.query("limit");
    let requested = limitParam ? Number.parseInt(limitParam, 10) : 100;
    if (!Number.isFinite(requested) || requested < 1) requested = 100;
    if (requested > 1_000) requested = 1_000;

    // Fetch one extra row so the response can state whether the Console should
    // offer "Load more" without doing a separate count query. This matches the
    // public Files API contract already used by the Cloudflare deployment.
    const rows = await deps.files.list({
      tenantId: c.var.tenant_id,
      permittedIds: await deps.permittedIds?.(c),
      sessionId: c.req.query("scope_id") ?? undefined,
      scope: scope === "workspace" ? "tenant" : undefined,
      filenameQuery: c.req.query("q")?.trim() || undefined,
      beforeId: c.req.query("before_id") ?? undefined,
      afterId: c.req.query("after_id") ?? undefined,
      order: c.req.query("order") === "asc" ? "asc" : "desc",
      limit: requested + 1,
    });
    const page = rows.slice(0, requested).map(toFileRecord);
    return c.json({
      data: page,
      has_more: rows.length > requested,
      first_id: page[0]?.id,
      last_id: page[page.length - 1]?.id,
    });
  });

  app.get("/:id", async (c) => {
    const row = await deps.files.get({ tenantId: c.var.tenant_id, fileId: c.req.param("id") });
    if (!row) return c.json({ error: "File not found" }, 404);
    return c.json(toFileRecord(row));
  });

  app.delete("/:id", async (c) => {
    const tenantId = c.var.tenant_id;
    const fileId = c.req.param("id");
    const row = await deps.files.get({ tenantId, fileId });
    if (!row) return c.json({ error: "File not found" }, 404);
    if (!(await deps.authorizeFile({
      tenantId,
      actor: c.var.auth_actor,
      createdBy: { type: row.created_by_type ?? "system", id: row.created_by_id ?? "legacy" },
    }))) return c.json({ error: "Forbidden" }, 403);
    await deps.files.delete({ tenantId, fileId });
    await deps.blobs.delete(row.r2_key).catch(() => undefined);
    return c.json({ type: "file_deleted", id: fileId });
  });

  return app;
}
