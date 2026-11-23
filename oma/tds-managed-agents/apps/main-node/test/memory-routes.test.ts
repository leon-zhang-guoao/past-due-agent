import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { buildMemoryRoutes } from "../../../packages/http-routes/src/memory/index.js";
import { createInMemoryMemoryStoreService } from "@open-managed-agents/memory-store/test-fakes";

describe("memory routes", () => {
  it("lists and retrieves memory versions as JSON", async () => {
    const { service } = createInMemoryMemoryStoreService();
    const store = await service.createStore({ tenantId: "tenant-1", name: "version-test" });
    const memory = await service.writeByPath({
      tenantId: "tenant-1", storeId: store.id, path: "/proof.txt", content: "old",
      actor: { type: "user", id: "user-1" },
    });
    await service.writeByPath({
      tenantId: "tenant-1", storeId: store.id, path: "/proof.txt", content: "new",
      actor: { type: "user", id: "user-1" },
    });
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      c.set("auth_actor", { type: "user", id: "user-1" });
      await next();
    });
    app.route("/v1/memory_stores", buildMemoryRoutes({
      services: { memory: service } as never,
    }));

    const listResponse = await app.request(
      `/v1/memory_stores/${store.id}/memory_versions?memory_id=${memory.id}`,
    );
    expect(listResponse.status).toBe(200);
    expect(listResponse.headers.get("content-type")).toContain("application/json");
    const listed = await listResponse.json() as { data: Array<{ id: string; memory_id: string }> };
    expect(listed.data).toHaveLength(2);
    expect(listed.data.every((version) => version.memory_id === memory.id)).toBe(true);

    const retrieveResponse = await app.request(
      `/v1/memory_stores/${store.id}/memory_versions/${listed.data[0].id}`,
    );
    expect(retrieveResponse.status).toBe(200);
    expect(await retrieveResponse.json()).toMatchObject({
      id: listed.data[0].id,
      memory_id: memory.id,
    });
  });

  it("updates an existing memory by id", async () => {
    const { service } = createInMemoryMemoryStoreService();
    const store = await service.createStore({ tenantId: "tenant-1", name: "mount-test" });
    const memory = await service.writeByPath({
      tenantId: "tenant-1", storeId: store.id, path: "/proof.txt", content: "old",
      actor: { type: "user", id: "user-1" },
    });
    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      c.set("auth_actor", { type: "user", id: "user-1" });
      await next();
    });
    app.route("/v1/memory_stores", buildMemoryRoutes({
      services: { memory: service } as never,
    }));

    const response = await app.request(
      `/v1/memory_stores/${store.id}/memories/${memory.id}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: "new",
          precondition: { type: "content_sha256", content_sha256: memory.content_sha256 },
        }),
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: memory.id, content: "new" });
  });
});
