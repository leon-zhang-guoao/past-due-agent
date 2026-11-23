import { describe, expect, it } from "vitest";
import { createInMemoryFileService } from "./test-fakes";

describe("FileService.create", () => {
  it("persists an explicit creator for collaborative-resource authorization", async () => {
    const { service } = createInMemoryFileService();

    const file = await service.create({
      id: "file-1",
      tenantId: "tenant-1",
      filename: "report.csv",
      mediaType: "text/csv",
      sizeBytes: 12,
      r2Key: "tenant-1/file-1",
      createdBy: { type: "user", id: "user-1" },
    });

    expect(file.created_by_type).toBe("user");
    expect(file.created_by_id).toBe("user-1");
  });

  it("marks internal callers as system legacy rather than leaving owner blank", async () => {
    const { service } = createInMemoryFileService();

    const file = await service.create({
      id: "file-2",
      tenantId: "tenant-1",
      filename: "generated.txt",
      mediaType: "text/plain",
      sizeBytes: 9,
      r2Key: "tenant-1/file-2",
    });

    expect(file.created_by_type).toBe("system");
    expect(file.created_by_id).toBe("legacy");
  });
});
