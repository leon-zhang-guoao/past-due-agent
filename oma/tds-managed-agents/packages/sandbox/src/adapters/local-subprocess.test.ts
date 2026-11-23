import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalSubprocessSandbox } from "./local-subprocess";

const cleanup: string[] = [];

afterEach(() => {
  for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true });
});

// Windows development machines commonly disallow symlink creation without
// Developer Mode/admin rights. The local-subprocess adapter itself targets
// the POSIX main-node runtime, so exercise the actual mount contract there.
describe.skipIf(process.platform === "win32")("LocalSubprocessSandbox memory mounts", () => {
  it("exposes the default mount to shell commands through its per-store environment variable", async () => {
    const root = mkdtempSync(join(tmpdir(), "oma-local-memory-"));
    cleanup.push(root);
    const memoryRoot = join(root, "memory-blobs");
    mkdirSync(join(memoryRoot, "memstore-1"), { recursive: true });
    writeFileSync(join(memoryRoot, "memstore-1", "proof.txt"), "memory-mounted-ok");

    const sandbox = new LocalSubprocessSandbox({ workdir: join(root, "sandbox"), memoryRoot });
    await sandbox.mountMemoryStore({ storeName: "mount-test", storeId: "memstore-1" });

    await expect(sandbox.exec('cat "$OMA_MEMORY_MOUNT_TEST/proof.txt"')).resolves.toBe("memory-mounted-ok");
    await expect(sandbox.exec("cat .mnt/memory/mount-test/proof.txt")).resolves.toBe("memory-mounted-ok");
  });

  it("keeps read-only enforcement when callers use the workdir-relative mount", async () => {
    const root = mkdtempSync(join(tmpdir(), "oma-local-memory-"));
    cleanup.push(root);
    const memoryRoot = join(root, "memory-blobs");
    mkdirSync(join(memoryRoot, "memstore-1"), { recursive: true });

    const sandbox = new LocalSubprocessSandbox({ workdir: join(root, "sandbox"), memoryRoot });
    await sandbox.mountMemoryStore({
      storeName: "read-only",
      storeId: "memstore-1",
      access: "read_only",
    });

    await expect(sandbox.writeFile(".mnt/memory/read-only/blocked.txt", "nope")).rejects.toThrow(
      "EACCES: memory store read-only mounted read-only",
    );
    await expect(sandbox.writeFile(join(sandbox.getHomeDir(), ".mnt/memory/read-only/blocked.txt"), "nope")).rejects.toThrow(
      "EACCES: memory store read-only mounted read-only",
    );
  });
});

describe("LocalSubprocessSandbox session paths", () => {
  it("shares files between absolute home paths, relative paths and /workspace aliases", async () => {
    const root = mkdtempSync(join(tmpdir(), "oma-local-paths-"));
    cleanup.push(root);
    const sandbox = new LocalSubprocessSandbox({ workdir: root });
    const absolutePath = join(sandbox.getHomeDir(), ".skills/demo/references/guide.md");
    expect(await sandbox.writeFile(absolutePath, "absolute")).toBe(absolutePath);
    expect(await sandbox.readFile(".skills/demo/references/guide.md")).toBe("absolute");
    expect(await sandbox.readFile("/workspace/.skills/demo/references/guide.md")).toBe("absolute");
    await sandbox.writeFile("/workspace/.skills/demo/references/guide.md", "alias");
    expect(await sandbox.readFile(absolutePath)).toBe("alias");
    await sandbox.writeFile(".skills/demo/references/guide.md", "relative");
    expect(await sandbox.readFile(absolutePath)).toBe("relative");
    expect(await sandbox.exec("cat .skills/demo/references/guide.md")).toBe("relative");
  });
});
