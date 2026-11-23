import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  createInMemoryFileService,
  ManualClock,
} from "@open-managed-agents/files-store/test-fakes";
import { buildNodeFileRoutes } from "../src/routes/files.js";

describe("node file routes", () => {
  it("searches filenames before applying cursor pagination", async () => {
    const clock = new ManualClock(1_000);
    const { service } = createInMemoryFileService({ clock });
    for (let i = 0; i < 25; i++) {
      await service.create({
        id: `file-${String(i).padStart(2, "0")}`,
        tenantId: "tenant-1",
        filename: i === 0 ? "Target-Report.csv" : `ordinary-${i}.txt`,
        mediaType: "text/plain",
        sizeBytes: 1,
        r2Key: `tenant-1/file-${i}`,
      });
      clock.advance(1_000);
    }
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", "tenant-1"); await next(); });
    app.route("/v1/files", buildNodeFileRoutes({
      files: service,
      blobs: { delete: async () => undefined },
      authorizeFile: async () => true,
    }));

    const response = await app.request("http://oma.test/v1/files?q=target-report&limit=1");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: [{ id: "file-00", filename: "Target-Report.csv" }],
      has_more: false,
    });
  });

  it("returns cursor metadata so the Files page can load every workspace file", async () => {
    const clock = new ManualClock(1_000);
    const { service } = createInMemoryFileService({ clock });
    for (const id of ["file-3", "file-2", "file-1"]) {
      await service.create({
        id,
        tenantId: "tenant-1",
        filename: `${id}.txt`,
        mediaType: "text/plain",
        sizeBytes: 1,
        r2Key: `tenant-1/${id}`,
      });
      clock.advance(1_000);
    }
    await service.create({
      id: "file-session",
      tenantId: "tenant-1",
      sessionId: "sess-1",
      filename: "session.txt",
      mediaType: "text/plain",
      sizeBytes: 1,
      r2Key: "tenant-1/file-session",
    });

    const app = new Hono();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      await next();
    });
    app.route("/v1/files", buildNodeFileRoutes({
      files: service,
      blobs: { delete: async () => undefined },
      authorizeFile: async () => true,
    }));

    const first = await app.request("http://oma.test/v1/files?scope=workspace&limit=2");
    expect(first.status).toBe(200);
    const firstPage = await first.json() as {
      data: Array<{ id: string }>;
      has_more: boolean;
      first_id?: string;
      last_id?: string;
    };
    expect(firstPage.data.map((file) => file.id)).toEqual(["file-1", "file-2"]);
    expect(firstPage).toMatchObject({
      has_more: true,
      first_id: "file-1",
      last_id: "file-2",
    });

    const second = await app.request(
      `http://oma.test/v1/files?scope=workspace&limit=2&before_id=${firstPage.last_id}`,
    );
    const secondPage = await second.json() as {
      data: Array<{ id: string }>;
      has_more: boolean;
    };
    expect(secondPage.data.map((file) => file.id)).toEqual(["file-3"]);
    expect(secondPage.has_more).toBe(false);
  });
});
