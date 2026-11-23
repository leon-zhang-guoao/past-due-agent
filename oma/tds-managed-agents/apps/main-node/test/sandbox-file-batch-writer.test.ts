import { describe, expect, it, vi } from "vitest";
import { SANDBOX_WRITE_BATCH_MAX_BYTES, SANDBOX_WRITE_BATCH_MAX_FILES } from "@open-managed-agents/execution-plane";
import { SandboxFileBatchWriter } from "../src/lib/sandbox-file-batch-writer.js";
import { mountSkillFiles } from "../src/lib/skill-file-mounter.js";

function sandbox() {
  return {
    exec: async () => "", readFile: async () => "", writeFile: vi.fn(async (path: string) => path),
    writeFileBytes: vi.fn(async (path: string) => path),
    writeFilesBytes: vi.fn(async (_files: readonly { path: string; bytes: Uint8Array }[]) => {}),
  };
}

describe("SandboxFileBatchWriter", () => {
  it("bounds count and bytes while large single files retain the existing transport", async () => {
    const sb = sandbox();
    const writer = new SandboxFileBatchWriter(sb);
    for (let i = 0; i < SANDBOX_WRITE_BATCH_MAX_FILES + 1; i++) await writer.add({ path: `/${i}`, bytes: new Uint8Array([i]) });
    await writer.add({ path: "/max", bytes: new Uint8Array(SANDBOX_WRITE_BATCH_MAX_BYTES) });
    await writer.add({ path: "/large", bytes: new Uint8Array(SANDBOX_WRITE_BATCH_MAX_BYTES + 1) });
    await writer.flush();
    expect(sb.writeFilesBytes.mock.calls.map(([files]) => files.length)).toEqual([SANDBOX_WRITE_BATCH_MAX_FILES, 1, 1]);
    expect(sb.writeFileBytes).toHaveBeenCalledExactlyOnceWith("/large", expect.any(Uint8Array));
  });

  it("splits duplicate target paths to preserve last-write order", async () => {
    const sb = sandbox();
    const writer = new SandboxFileBatchWriter(sb);
    await writer.add({ path: "/same", bytes: new Uint8Array([1]) });
    await writer.add({ path: "/same", bytes: new Uint8Array([2]) });
    await writer.flush();
    expect(sb.writeFilesBytes.mock.calls.map(([files]) => [...files[0]!.bytes])).toEqual([[1], [2]]);
  });

  it("does not advance mounted state after a partially failed batch", async () => {
    const sb = sandbox();
    sb.writeFilesBytes.mockRejectedValueOnce(new Error("partial write"));
    const onWritten = vi.fn();
    const writer = new SandboxFileBatchWriter(sb);
    await writer.add({ path: "/a", bytes: new Uint8Array([1]) }, onWritten);
    await writer.add({ path: "/b", bytes: new Uint8Array([2]) }, onWritten);
    await expect(writer.flush()).rejects.toThrow("partial write");
    expect(onWritten).not.toHaveBeenCalled();
    expect(sb.writeFileBytes).not.toHaveBeenCalled();
  });
});

describe("mountSkillFiles", () => {
  it("batches twenty skill files and retains path validation", async () => {
    const sb = sandbox();
    const files = Array.from({ length: 20 }, (_, i) => ({ filename: i ? `scripts/${i}.bin` : "SKILL.md", bytes: new Uint8Array([0, 255, i]) }));
    const mounted = await mountSkillFiles({ sandbox: sb, skillDir: "/sandbox/.skills/demo", files: [...files, { filename: "../escape", bytes: new Uint8Array() }] });
    expect(sb.writeFilesBytes).toHaveBeenCalledExactlyOnceWith(files.map((file) => ({ path: `/sandbox/.skills/demo/${file.filename}`, bytes: file.bytes })));
    expect(mounted).toHaveLength(20);
    expect(sb.writeFileBytes).not.toHaveBeenCalled();
  });

  it("preserves best-effort skill mounting after a batch failure", async () => {
    const sb = sandbox();
    sb.writeFilesBytes.mockRejectedValueOnce(new Error("batch failed"));
    sb.writeFileBytes.mockImplementation(async (path) => {
      if (path.endsWith("bad.bin")) throw new Error("file failed");
      return path;
    });
    const onFileError = vi.fn();
    const mounted = await mountSkillFiles({
      sandbox: sb, skillDir: "/sandbox/.skills/demo", onFileError,
      files: ["SKILL.md", "bad.bin", "scripts/good.py"].map((filename) => ({ filename, bytes: new Uint8Array([1]) })),
    });
    expect(mounted.map((entry) => entry.source_path)).toEqual(["SKILL.md", "scripts/good.py"]);
    expect(onFileError).toHaveBeenCalledExactlyOnceWith("bad.bin", expect.any(Error));
    expect(sb.writeFileBytes).toHaveBeenCalledTimes(3);
  });

  it("uses the existing per-file API on adapters without batch support", async () => {
    const sb = sandbox();
    const { writeFilesBytes: _batch, ...legacy } = sb;
    const files = [{ filename: "SKILL.md", bytes: new Uint8Array([1]) }, { filename: "empty", bytes: new Uint8Array() }];
    const mounted = await mountSkillFiles({ sandbox: legacy, skillDir: "/sandbox/.skills/demo", files });
    expect(mounted).toHaveLength(2);
    expect(legacy.writeFileBytes.mock.calls.map(([path]) => path)).toEqual(["/sandbox/.skills/demo/SKILL.md", "/sandbox/.skills/demo/empty"]);
    expect(sb.writeFilesBytes).not.toHaveBeenCalled();
  });
});
