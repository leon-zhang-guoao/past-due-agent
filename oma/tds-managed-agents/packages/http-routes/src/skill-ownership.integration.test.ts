import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";
import { InMemoryKvStore } from "@open-managed-agents/kv-store";
import { buildSkillsRoutes } from "../../../apps/main-node/src/routes/skills";

describe("Node Skill routes ownership", () => {
  it("lets Members view another member's skill", async () => {
    const { app } = await fixture();

    const response = await app.request("http://oma.test/skill-1", {
      headers: { "x-user-id": "member-2" },
    });

    expect(response.status).toBe(200);
    expect((await response.json() as { id: string }).id).toBe("skill-1");
  });

  it("rejects a Member deleting another member's skill with an actionable error", async () => {
    const { app, kv } = await fixture();

    const response = await app.request("http://oma.test/skill-1", {
      method: "DELETE",
      headers: { "x-user-id": "member-2" },
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "resource_not_owned",
        message: "Only the creator or a workspace Admin or Owner can delete this skill.",
        resource_type: "skill",
        action: "delete",
      },
    });
    expect(await kv.get("t:tenant-1:skill:skill-1")).not.toBeNull();
  });

  it("rejects a Member uploading a new version of another member's skill", async () => {
    const { app } = await fixture();
    const form = new FormData();
    form.set("file", new File(["not a zip"], "skill.zip", { type: "application/zip" }));

    const response = await app.request("http://oma.test/skill-1/versions/upload", {
      method: "POST",
      headers: { "x-user-id": "member-2" },
      body: form,
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "resource_not_owned", action: "update" },
    });
  });
});

async function fixture() {
  const kv = new InMemoryKvStore();
  await kv.put("t:tenant-1:skill:skill-1", JSON.stringify({
    id: "skill-1",
    display_title: "Owner's Skill",
    name: "owner-skill",
    description: "A private custom skill.",
    source: "custom",
    latest_version: "1",
    created_by_type: "user",
    created_by_id: "member-1",
    created_at: "2026-01-01T00:00:00.000Z",
  }));

  const routes = buildSkillsRoutes({
    kv,
    filesBlob: new InMemoryBlobStore(),
    authorizeSkill: async ({ actor, action, createdBy }) =>
      action === "skill.create" || (!!actor && (!createdBy || actor.id === createdBy.id)),
  });
  const app = new Hono<{
    Variables: { tenant_id: string; auth_actor?: { type: "user"; id: string } };
  }>();
  app.use("*", async (c, next) => {
    const userId = c.req.header("x-user-id");
    if (userId) c.set("auth_actor", { type: "user", id: userId });
    c.set("tenant_id", "tenant-1");
    await next();
  });
  app.route("/", routes);
  return { app, kv };
}
