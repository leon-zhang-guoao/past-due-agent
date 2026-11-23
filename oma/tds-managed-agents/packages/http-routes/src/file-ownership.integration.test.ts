import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";
import { createInMemoryFileService } from "../../files-store/src/test-fakes";
import { buildNodeFileRoutes } from "../../../apps/main-node/src/routes/files";

describe("Node File routes ownership", () => {
  it("allows the Member owner to delete a file and its blob", async () => {
    const { app, blobs, key } = await fixture("user-1");
    const response = await app.request("http://oma.test/file-1", { method: "DELETE", headers: { "x-user-id": "user-1" } });
    expect(response.status).toBe(200);
    expect(await blobs.head(key)).toBeNull();
  });

  it("rejects another Member and Operator from deleting a file", async () => {
    const { app, blobs, key } = await fixture("user-1");
    for (const userId of ["user-2", "operator-1"]) {
      const response = await app.request("http://oma.test/file-1", { method: "DELETE", headers: { "x-user-id": userId } });
      expect(response.status).toBe(403);
    }
    expect(await blobs.head(key)).not.toBeNull();
  });
});

async function fixture(ownerId: string) {
  const { service: files } = createInMemoryFileService();
  const blobs = new InMemoryBlobStore();
  const key = "tenant-1/file-1";
  await blobs.put(key, "contents");
  await files.create({ id: "file-1", tenantId: "tenant-1", filename: "notes.txt", mediaType: "text/plain", sizeBytes: 8, r2Key: key, createdBy: { type: "user", id: ownerId } });
  const routes = buildNodeFileRoutes({
    files,
    blobs,
    authorizeFile: async ({ actor, createdBy }) => !!actor && actor.id === createdBy.id,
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
  return { app, blobs, key };
}
