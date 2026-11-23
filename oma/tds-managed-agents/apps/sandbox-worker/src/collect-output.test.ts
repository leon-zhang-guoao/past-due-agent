import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import { listSandboxOutputs, prepareSandboxOutput, readSandboxOutputChunk, removeSandboxOutputSnapshot } from "./collect-output.js";

const run = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

function localExecutor(): SandboxExecutor {
  return { execChecked: async (command: string) => (await run("sh", ["-c", command], { maxBuffer: 256 * 1024 })).stdout } as SandboxExecutor;
}

describe("external worker output snapshot", () => {
  it("inventories nested files and reports symlinks without following them", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-artifact-inventory-")); roots.push(root);
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested", "one.bin"), new Uint8Array([1, 2]));
    await writeFile(join(root, "two.bin"), new Uint8Array([3]));
    await symlink("nested/one.bin", join(root, "link.bin"));
    expect(await listSandboxOutputs({ executor: localExecutor(), root, maxEntries: 4 })).toEqual([
      { relative_path: "link.bin", size_bytes: 0, error: "not a regular file" },
      { relative_path: "nested/one.bin", size_bytes: 2 },
      { relative_path: "two.bin", size_bytes: 1 },
    ]);
    await expect(listSandboxOutputs({ executor: localExecutor(), root, maxEntries: 2 })).rejects.toThrow("entry limit");
  });
  it("takes a regular binary snapshot and reads it in bounded chunks", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-artifact-worker-")); roots.push(root);
    const expected = new Uint8Array([0, 255, 42, 10]);
    await writeFile(join(root, "out.bin"), expected);
    const executor = localExecutor();
    const snapshot = await prepareSandboxOutput({ executor, root, relativePath: "out.bin", maxBytes: 16 });
    expect(snapshot).toMatchObject({ size: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e" });
    expect(await readSandboxOutputChunk({ executor, snapshot: snapshot.snapshot, offset: 0, length: 2 })).toEqual(expected.slice(0, 2));
    expect(await readSandboxOutputChunk({ executor, snapshot: snapshot.snapshot, offset: 2, length: 2 })).toEqual(expected.slice(2));
    await removeSandboxOutputSnapshot(executor, snapshot.snapshot);
  });

  it("finds workspace candidates outside outputs and rejects a changed candidate", async () => {
    const temp = await mkdtemp(join(tmpdir(), "oma-workspace-candidates-")); roots.push(temp);
    const root = await realpath(temp);
    await mkdir(join(root, "session", "outputs"), { recursive: true });
    await mkdir(join(root, "session", "resources"));
    await writeFile(join(root, "session", "resources", "input.bin"), "input");
    const relativePath = "session/outputs/report.docx";
    await writeFile(join(root, relativePath), "first");
    const executor = localExecutor();
    const candidates = await listSandboxOutputs({ executor, root, maxEntries: 10, workspace: true });
    expect(candidates).toEqual([{ relative_path: relativePath, size_bytes: 5, fingerprint: expect.any(String) }]);
    const snapshot = await prepareSandboxOutput({ executor, root, relativePath, maxBytes: 32, workspace: true, fingerprint: candidates[0].fingerprint });
    await removeSandboxOutputSnapshot(executor, snapshot.snapshot);
    await writeFile(join(root, relativePath), "second");
    await expect(prepareSandboxOutput({ executor, root, relativePath, maxBytes: 32, workspace: true, fingerprint: candidates[0].fingerprint }))
      .rejects.toThrow("File changed since this turn");
    await symlink(root, join(root, "alias"));
    await expect(listSandboxOutputs({ executor, root: join(root, "alias"), maxEntries: 10, workspace: true })).rejects.toThrow();
  });

  it("streams a file larger than one command result without truncation", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-artifact-worker-")); roots.push(root);
    const expected = Uint8Array.from({ length: 131_073 }, (_, index) => index % 251);
    await writeFile(join(root, "large.bin"), expected);
    const executor = localExecutor();
    const snapshot = await prepareSandboxOutput({ executor, root, relativePath: "large.bin", maxBytes: 131_073 });
    expect(snapshot.sha256).toBe("dd84db969f4ff2abb79c8c2fbc06e8d8e02c46d6481c958e057f7ad7a24c58a7");
    const received = new Uint8Array(expected.length);
    for (let offset = 0; offset < expected.length;) {
      const length = Math.min(64 * 1024, expected.length - offset);
      received.set(await readSandboxOutputChunk({ executor, snapshot: snapshot.snapshot, offset, length }), offset);
      offset += length;
    }
    expect(received).toEqual(expected);
    await removeSandboxOutputSnapshot(executor, snapshot.snapshot);
  });

  it("snapshots an explicitly selected directory into one ZIP with a manifest", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "oma-bundle-"))); roots.push(root);
    await mkdir(join(root, "site", "assets"), { recursive: true });
    await writeFile(join(root, "site", "index.html"), "hello");
    await writeFile(join(root, "site", "assets", "logo.svg"), "<svg/>");
    const snapshot = await prepareSandboxOutput({ executor: localExecutor(), root, relativePath: "site.zip",
      maxBytes: 1024, workspace: true, bundlePlan: { name: "site.zip", directory: "site", entry_path: "index.html", max_files: 4 } });
    expect(snapshot.bundle).toEqual({ members: [{ path: "assets/logo.svg", size_bytes: 6 },
      { path: "index.html", size_bytes: 5 }], entry_path: "index.html" });
    const { stdout } = await run("unzip", ["-p", snapshot.snapshot, "assets/logo.svg"]);
    expect(stdout).toBe("<svg/>");
  });

  it("rejects symlinks, directories, path escape and the byte limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-artifact-worker-")); roots.push(root);
    const executor = localExecutor();
    await writeFile(join(root, "out.bin"), new Uint8Array([1, 2, 3, 4]));
    await symlink("out.bin", join(root, "link.bin"));
    await mkdir(join(root, "dir"));
    for (const relativePath of ["link.bin", "dir", "../out.bin"]) {
      await expect(prepareSandboxOutput({ executor, root, relativePath, maxBytes: 16 })).rejects.toThrow();
    }
    await expect(prepareSandboxOutput({ executor, root, relativePath: "out.bin", maxBytes: 2 })).rejects.toThrow();
  });
});
