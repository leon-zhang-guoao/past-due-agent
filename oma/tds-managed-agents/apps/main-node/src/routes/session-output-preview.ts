import { Hono } from "hono";
import type { AuthActor } from "@open-managed-agents/auth";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import type { NodeSessionArtifactStore } from "../lib/node-session-artifacts.js";
import { readSessionPreviewBlob, SessionOutputPreview } from "../lib/session-output-preview.js";

type Variables = { tenant_id: string; auth_actor?: AuthActor };
const artifactIdPattern = /^artifact-[a-f0-9]{64}$/;

export function buildSessionOutputPreviewRoutes(deps: {
  preview?: SessionOutputPreview;
  artifacts: NodeSessionArtifactStore;
  getReadableSession(tenantId: string, sessionId: string, actor: AuthActor | undefined): Promise<SessionRow | null>;
}) {
  const app = new Hono<{ Variables: Variables }>();

  app.post("/:sessionId/outputs/artifacts/:artifactId/preview", async (c) => {
    const sessionId = c.req.param("sessionId");
    const artifactId = c.req.param("artifactId");
    if (!artifactIdPattern.test(artifactId)) return c.json({ error: "Invalid artifact ID" }, 400);
    const session = await deps.getReadableSession(c.var.tenant_id, sessionId, c.var.auth_actor);
    if (!session) return c.json({ error: "Session not found" }, 404);
    if (!deps.preview) return c.json({ error: "Session output preview is unavailable on this deployment" }, 503);
    const metadata = (await deps.artifacts.list(c.var.tenant_id, session.id)).find((item) => item.id === artifactId);
    if (!metadata) return c.json({ error: "Artifact not found" }, 404);
    const artifact = await deps.artifacts.read(c.var.tenant_id, session.id, artifactId);
    if (!artifact) return c.json({ error: "Artifact not found" }, 404);
    const grant = await deps.preview.mint({
      artifact: metadata,
      bytes: await readSessionPreviewBlob(artifact.body as ReadableStream<Uint8Array>, artifact.size),
    });
    c.header("Cache-Control", "private, no-store");
    if ("error" in grant) return c.json({ error: grant.error }, grant.status);
    return c.json(grant);
  });

  return app;
}
