import { describe, expect, it } from "vitest";
import { createInMemoryMemoryStoreService } from "./test-fakes";

describe("memory ownership", () => {
  it("preserves the creator of a store and its first memory", async () => {
    const { service } = createInMemoryMemoryStoreService();

    const store = await service.createStore({
      tenantId: "tenant-1",
      name: "team-notes",
      createdBy: { type: "user", id: "user-1" },
    });
    const memory = await service.writeByPath({
      tenantId: "tenant-1",
      storeId: store.id,
      path: "/notes.md",
      content: "initial note",
      actor: { type: "user", id: "user-1" },
    });

    expect(store).toMatchObject({
      created_by_type: "user",
      created_by_id: "user-1",
    });
    expect(memory).toMatchObject({
      created_by_type: "user",
      created_by_id: "user-1",
    });

    const updated = await service.writeByPath({
      tenantId: "tenant-1",
      storeId: store.id,
      path: "/notes.md",
      content: "edited note",
      actor: { type: "user", id: "user-2" },
    });
    expect(updated).toMatchObject({
      created_by_type: "user",
      created_by_id: "user-1",
    });
  });
});
