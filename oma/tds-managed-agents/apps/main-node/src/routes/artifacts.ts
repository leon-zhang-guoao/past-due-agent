import { Hono, type Context } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import type { ArtifactAccess, NodeArtifactLibrary } from "../lib/node-artifact-library.js";
import { readSessionPreviewBlob, type SessionOutputPreview } from "../lib/session-output-preview.js";

type Variables = { tenant_id: string; auth_actor?: AuthActor };
const collectedId = /^artifact-[a-f0-9]{64}$/;
const savedId = /^art_[a-f0-9]{64}$/;

export function buildArtifactRoutes(deps: {
  library: NodeArtifactLibrary;
  preview?: SessionOutputPreview;
  getReadableSession(tenantId: string, sessionId: string, actor: AuthActor | undefined): Promise<SessionRow | null>;
  accessContext(tenantId: string, actor: AuthActor | undefined): Promise<ArtifactAccess | null>;
}) {
  const app = new Hono<{ Variables: Variables }>();

  app.post("/sessions/:sessionId/outputs/artifacts/:artifactId/save", async (c) => {
    const id = c.req.param("artifactId");
    if (!collectedId.test(id)) return c.json({ error: "Invalid collected Artifact ID" }, 400);
    const scope = await deps.accessContext(c.var.tenant_id, c.var.auth_actor);
    if (!scope) return c.json({ error: "Artifact access denied" }, 403);
    const session = await deps.getReadableSession(scope.tenantId, c.req.param("sessionId"), c.var.auth_actor);
    const saved = session && await deps.library.save(scope, session, id);
    if (!saved) return c.json({ error: "Collected Artifact not available" }, 404);
    c.header("Cache-Control", "private, no-store");
    return c.json(saved);
  });

  const listArtifacts = async (c: Context<{ Variables: Variables }>, action: "read" | "use") => {
    const q = c.req.query("q")?.trim();
    const afterId = c.req.query("after_id");
    const limit = Number(c.req.query("limit") ?? 50);
    if ((q?.length ?? 0) > 256 || (afterId !== undefined && !savedId.test(afterId)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return c.json({ error: "Invalid Artifact list parameters" }, 400);
    }
    const scope = await deps.accessContext(c.var.tenant_id, c.var.auth_actor);
    if (!scope) return c.json({ error: "Artifact access denied" }, 403);
    c.header("Cache-Control", "private, no-store");
    return c.json(await deps.library.list(scope, { q, limit, afterId }, action));
  };
  app.get("/artifacts", (c) => listArtifacts(c, c.req.query("use") === "true" ? "use" : "read"));

  app.post("/artifacts/:id/preview", async (c) => {
    const id = c.req.param("id");
    const scope = await deps.accessContext(c.var.tenant_id, c.var.auth_actor);
    if (!scope || !savedId.test(id)) return c.json({ error: "Artifact not found" }, 404);
    if (!deps.preview) return c.json({ error: "Artifact preview is unavailable on this deployment" }, 503);
    const result = await deps.library.read(scope, id);
    if (!result) return c.json({ error: "Artifact not found" }, 404);
    const grant = await deps.preview.mint({
      artifact: result.artifact,
      bytes: await readSessionPreviewBlob(result.blob.body, result.blob.size),
    });
    c.header("Cache-Control", "private, no-store");
    return "error" in grant ? c.json({ error: grant.error }, grant.status) : c.json(grant);
  });

  app.get("/artifacts/:id/download", async (c) => {
    const id = c.req.param("id");
    const scope = await deps.accessContext(c.var.tenant_id, c.var.auth_actor);
    const result = scope && savedId.test(id) && await deps.library.read(scope, id);
    if (!result) return c.json({ error: "Artifact not found" }, 404);
    const { artifact, blob } = result;
    return new Response(blob.body, { headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": artifact.media_type,
      "Content-Length": String(blob.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.filename).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase())}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox",
    } });
  });

  return app;
}
