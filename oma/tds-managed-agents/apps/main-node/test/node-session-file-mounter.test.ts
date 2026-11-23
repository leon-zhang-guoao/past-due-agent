import { describe, expect, it } from "vitest";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import type { SessionEvent } from "@open-managed-agents/shared";
import { NodeSessionFileMounter, fileIdsReferencedByMessages } from "../src/lib/node-session-file-mounter.js";

describe("NodeSessionFileMounter", () => {
  it("sends four attachments in one binary-safe batch and skips them on the next sync", async () => {
    const sessionFiles = Array.from({ length: 4 }, (_, i) => fileRow(`file-${i}`, `input-${i}.bin`));
    const blobs = new InMemoryBlobStore();
    const payloads = [new Uint8Array([0, 255]), new Uint8Array(), new Uint8Array([128]), new Uint8Array([1])];
    for (const [i, file] of sessionFiles.entries()) await blobs.put(file.r2_key, payloads[i]!);
    const batches: Array<Array<{ path: string; bytes: Uint8Array }>> = [];
    const writes: string[] = [];
    const sandbox = {
      exec: async () => "", readFile: async () => "",
      writeFile: async (path: string) => { writes.push(path); return path; },
      writeFileBytes: async (path: string) => { writes.push(path); return path; },
      writeFilesBytes: async (files: Array<{ path: string; bytes: Uint8Array }>) => { batches.push(files); },
    };
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1", sessionId: "sess-1", blobs,
      sessions: { listResources: async () => [] },
      files: { list: async () => sessionFiles, get: async ({ fileId }) => sessionFiles.find((f) => f.id === fileId) ?? null },
    });

    await mounter.sync(sandbox);
    await mounter.sync(sandbox);

    expect(batches).toEqual([sessionFiles.map((file, i) => ({ path: `/sandbox/session/uploads/${file.filename}`, bytes: payloads[i] }))]);
    expect(writes).toEqual([]);
    expect(mounter.attachmentManifest()).toHaveLength(4);
  });

  it("retries a failed attachment batch without publishing a half-mounted manifest", async () => {
    const sessionFiles = [fileRow("file-1"), fileRow("file-2")];
    const blobs = new InMemoryBlobStore();
    for (const file of sessionFiles) await blobs.put(file.r2_key, new Uint8Array([255]));
    let fail = true;
    const batches: string[][] = [];
    const sandbox = {
      exec: async () => "", readFile: async () => "", writeFile: async (path: string) => path,
      writeFilesBytes: async (files: readonly { path: string; bytes: Uint8Array }[]) => {
        batches.push(files.map((file) => file.path));
        if (fail) throw new Error("partial batch");
      },
    };
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1", sessionId: "sess-1", blobs,
      sessions: { listResources: async () => [] },
      files: { list: async () => sessionFiles, get: async ({ fileId }) => sessionFiles.find((file) => file.id === fileId) ?? null },
    });
    await expect(mounter.sync(sandbox)).rejects.toThrow("partial batch");
    expect(mounter.attachmentManifest()).toEqual([]);
    fail = false;
    await mounter.sync(sandbox);
    expect(batches).toHaveLength(2);
    expect(batches[1]).toEqual(batches[0]);
    expect(mounter.attachmentManifest()).toHaveLength(2);
  });

  it("mounts a session upload referenced by the first message even when list misses it", async () => {
    const file = fileRow("file-attached", "input.eml");
    const message = {
      type: "user.message",
      content: [{ type: "document", source: { type: "file", file_id: file.id, media_type: "message/rfc822" } }],
    } as SessionEvent;
    const blobs = new InMemoryBlobStore();
    await blobs.put(file.r2_key, new TextEncoder().encode("message"));
    const writes: string[] = [];
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1", sessionId: "sess-1",
      sessions: { listResources: async () => [] },
      files: {
        get: async ({ fileId }) => fileId === file.id ? file : null,
        list: async () => [],
      },
      blobs,
      referencedFileIds: async () => fileIdsReferencedByMessages([message]),
    });
    await mounter.sync({
      exec: async () => "", readFile: async () => "", writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => { writes.push(path); return path; },
    } satisfies SandboxExecutor);
    expect(writes).toEqual(["/sandbox/session/uploads/input.eml"]);
    expect(mounter.attachmentManifest()).toEqual([
      { fileId: file.id, path: "/sandbox/session/uploads/input.eml", mediaType: file.media_type },
    ]);
  });

  it("mounts IDs passed with the current message before the event log can expose them", async () => {
    const file = fileRow("file-current", "batch.csv");
    const blobs = new InMemoryBlobStore();
    await blobs.put(file.r2_key, new TextEncoder().encode("one,two"));
    const writes: string[] = [];
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1", sessionId: "sess-1",
      sessions: { listResources: async () => [] },
      files: {
        get: async ({ fileId }) => fileId === file.id ? file : null,
        list: async () => [],
      },
      blobs,
      referencedFileIds: async () => [],
    });
    const sandbox = {
      exec: async () => "", readFile: async () => "", writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => { writes.push(path); return path; },
    } satisfies SandboxExecutor;

    await mounter.sync(sandbox);
    await mounter.sync(sandbox, [file.id]);

    expect(writes).toEqual(["/sandbox/session/uploads/batch.csv"]);
    expect(mounter.attachmentManifest()).toEqual([
      { fileId: file.id, path: "/sandbox/session/uploads/batch.csv", mediaType: file.media_type },
    ]);
  });

  it("attributes multi-file sync delay to sequential sandbox writes", async () => {
    const sessionFiles = Array.from({ length: 4 }, (_, index) => fileRow(`file-${index + 1}`));
    const blobs = new InMemoryBlobStore();
    for (const file of sessionFiles) await blobs.put(file.r2_key, new Uint8Array([1]));
    const timings: Array<{ stage: string; durationMs: number }> = [];
    const sandbox = {
      exec: async () => "",
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return path;
      },
    } satisfies SandboxExecutor;
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: { listResources: async () => [] },
      files: {
        get: async ({ fileId }) => sessionFiles.find((file) => file.id === fileId) ?? null,
        list: async () => sessionFiles,
      },
      blobs,
      onTiming: (timing) => timings.push(timing),
    });

    await mounter.sync(sandbox);

    const writes = timings.filter((timing) => timing.stage === "sandbox_write");
    expect(writes).toHaveLength(4);
    expect(writes.every((timing) => timing.durationMs >= 8)).toBe(true);
    expect(timings.find((timing) => timing.stage === "sync")?.durationMs).toBeGreaterThanOrEqual(32);
  });

  it("mounts session-scoped files and picks up files added after sandbox warmup", async () => {
    const resources: ReturnType<typeof fileResource>[] = [];
    const sessionFiles = [fileRow("file-1")];
    const files = new Map(sessionFiles.map((file) => [file.id, file]));
    files.set("file-2", fileRow("file-2"));
    const blobs = new InMemoryBlobStore();
    await blobs.put("t/tenant-1/files/file-1", new Uint8Array([1, 2, 3]));
    await blobs.put("t/tenant-1/files/file-2", new Uint8Array([4, 5, 6]));

    const writes: Array<{ path: string; bytes: number[] }> = [];
    const sandbox = {
      exec: async () => "",
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string, bytes: Uint8Array) => {
        writes.push({ path, bytes: [...bytes] });
        return path;
      },
    } satisfies SandboxExecutor;

    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: {
        listResources: async () => resources,
      },
      files: {
        get: async ({ fileId }) => files.get(fileId) ?? null,
        list: async () => sessionFiles,
      },
      blobs,
    });

    await mounter.sync(sandbox);
    sessionFiles.push(files.get("file-2")!);
    await mounter.sync(sandbox);
    await mounter.sync(sandbox);

    expect(writes).toEqual([
      { path: "/sandbox/session/uploads/file-1.bin", bytes: [1, 2, 3] },
      { path: "/sandbox/session/uploads/file-2.bin", bytes: [4, 5, 6] },
    ]);
    expect(mounter.attachmentManifest()).toEqual([
      { fileId: "file-1", path: "/sandbox/session/uploads/file-1.bin", mediaType: "application/octet-stream" },
      { fileId: "file-2", path: "/sandbox/session/uploads/file-2.bin", mediaType: "application/octet-stream" },
    ]);
  });

  it("does not create a filename alias when session uploads share a name", async () => {
    const sessionFiles = [fileRow("file-1", "report.csv"), fileRow("file-2", "report.csv")];
    const blobs = new InMemoryBlobStore();
    for (const file of sessionFiles) {
      await blobs.put(file.r2_key, new Uint8Array([1]));
    }
    const writes: string[] = [];
    const commands: string[] = [];
    const sandbox = {
      exec: async (command: string) => { commands.push(command); return ""; },
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => {
        writes.push(path);
        return path;
      },
    } satisfies SandboxExecutor;
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: { listResources: async () => [] },
      files: {
        get: async ({ fileId }) => sessionFiles.find((file) => file.id === fileId) ?? null,
        list: async () => sessionFiles,
      },
      blobs,
    });

    await mounter.sync(sandbox);

    expect(writes).toEqual([
      "/sandbox/session/uploads/file-1",
      "/sandbox/session/uploads/file-2",
    ]);
    expect(commands).toEqual([
      "rm -rf -- '/sandbox/files'",
      "rm -f -- '/sandbox/session/uploads/report.csv'",
    ]);
  });

  it("does not expose workspace files without an explicit session resource", async () => {
    const globalFile = fileRow("file-global", "case_studies.txt", { scope: "tenant" });
    const blobs = new InMemoryBlobStore();
    await blobs.put(globalFile.r2_key, new TextEncoder().encode("case study"));
    const writes: string[] = [];
    const sandbox = {
      exec: async () => "",
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => {
        writes.push(path);
        return path;
      },
    } satisfies SandboxExecutor;
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: { listResources: async () => [] },
      files: {
        get: async ({ fileId }) => fileId === globalFile.id ? globalFile : null,
        list: async ({ sessionId }) => sessionId ? [] : [globalFile],
      },
      blobs,
    });

    await mounter.sync(sandbox);

    expect(writes).toEqual([]);
  });

  it("mounts default and legacy default paths under the sandbox-reported workspace", async () => {
    const resources = [fileResource("res-1", "file-1", "/sandbox/session/uploads/legacy.bin")];
    const sessionFile = fileRow("file-2", "fresh.bin");
    const files = new Map([["file-1", fileRow("file-1")], ["file-2", sessionFile]]);
    const blobs = new InMemoryBlobStore();
    await blobs.put("t/tenant-1/files/file-1", new Uint8Array([1]));
    await blobs.put("t/tenant-1/files/file-2", new Uint8Array([2]));
    const writes: string[] = [];
    const sandbox = {
      getHomeDir: () => "/home/playwright",
      exec: async () => "",
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => { writes.push(path); return path; },
    } satisfies SandboxExecutor;
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1", sessionId: "sess-1",
      sessions: { listResources: async () => resources },
      files: {
        get: async ({ fileId }) => files.get(fileId) ?? null,
        list: async ({ sessionId }) => sessionId ? [sessionFile] : [],
      },
      blobs,
    });

    await mounter.sync(sandbox);

    expect(writes).toEqual([
      "/home/playwright/session/uploads/legacy.bin",
      "/home/playwright/session/uploads/fresh.bin",
    ]);
  });

  it("respects explicit file resource mount paths", async () => {
    const resources = [fileResource("res-1", "file-1", "/sandbox/custom/input.bin")];
    const file = fileRow("file-1");
    const blobs = new InMemoryBlobStore();
    await blobs.put(file.r2_key, new Uint8Array([7, 8, 9]));

    const writes: Array<{ path: string; bytes: number[] }> = [];
    const sandbox = {
      exec: async () => "",
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string, bytes: Uint8Array) => {
        writes.push({ path, bytes: [...bytes] });
        return path;
      },
    } satisfies SandboxExecutor;

    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: {
        listResources: async () => resources,
      },
      files: {
        get: async () => file,
        list: async () => [],
      },
      blobs,
    });

    await mounter.sync(sandbox);

    expect(writes).toEqual([
      { path: "/sandbox/custom/input.bin", bytes: [7, 8, 9] },
    ]);
  });

  it("removes detached session resources and stale legacy workspace mounts", async () => {
    const resources = [fileResource("res-1", "file-1")];
    const file = fileRow("file-1", "report.csv", { scope: "tenant" });
    const blobs = new InMemoryBlobStore();
    await blobs.put(file.r2_key, new Uint8Array([7, 8, 9]));
    const commands: string[] = [];
    const sandbox = {
      exec: async (command: string) => { commands.push(command); return ""; },
      readFile: async () => "",
      writeFile: async (path: string) => path,
      writeFileBytes: async (path: string) => path,
    } satisfies SandboxExecutor;
    const mounter = new NodeSessionFileMounter({
      tenantId: "tenant-1",
      sessionId: "sess-1",
      sessions: { listResources: async () => resources },
      files: {
        get: async () => file,
        list: async () => [],
      },
      blobs,
    });

    await mounter.sync(sandbox);
    resources.length = 0;
    await mounter.sync(sandbox);

    expect(commands).toEqual([
      "rm -rf -- '/sandbox/files'",
      "rm -f -- '/sandbox/session/resources/file-1'",
      "rm -f -- '/sandbox/session/resources/report.csv'",
    ]);
  });
});

function fileResource(id: string, fileId: string, mountPath?: string) {
  return {
    id,
    session_id: "sess-1",
    type: "file" as const,
    created_at: "2026-07-16T00:00:00.000Z",
    resource: {
      id,
      session_id: "sess-1",
      type: "file" as const,
      file_id: fileId,
      ...(mountPath ? { mount_path: mountPath } : {}),
      created_at: "2026-07-16T00:00:00.000Z",
    },
  };
}

function fileRow(
  id: string,
  filename = `${id}.bin`,
  options: { scope?: "session" | "tenant" } = {},
) {
  const scope = options.scope ?? "session";
  return {
    id,
    tenant_id: "tenant-1",
    session_id: scope === "session" ? "sess-1" : null,
    scope,
    filename,
    media_type: "application/octet-stream",
    size_bytes: 4,
    downloadable: true,
    r2_key: `t/tenant-1/files/${id}`,
    created_at: "2026-07-16T00:00:00.000Z",
  };
}
