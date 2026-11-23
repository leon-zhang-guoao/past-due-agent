import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeOutputCollections } from "../src/lib/node-output-collections";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

describe("directory collection report", () => {
  it("enforces the remaining byte budget against files that grow after inventory", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-output-growth-")); roots.push(root);
    const store = new NodeSessionArtifactStore(root, { maxBytes: 10 });
    const scope = { tenantId: "tenant", sessionId: "session", environmentId: "env", sandboxId: "sandbox", generation: 1 };
    const collector = new NodeOutputCollections(root, {
      inventory: async () => [{ relative_path: "a.bin", size_bytes: 1 }, { relative_path: "b.bin", size_bytes: 1 }],
      collect: async (scope, path, _timeout, _signal, maxBytes) => {
        const transfer = { ...scope, workId: path };
        const bytes = new Uint8Array([1, 2, 3]);
        await store.begin({ ...transfer, relativePath: path, size: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex") }, maxBytes);
        await store.append(transfer, 0, bytes);
        return store.complete(transfer);
      },
    }, { max_total_bytes: 4, max_file_bytes: 10, retries: 0 });
    expect(await collector.collect(scope, "manual")).toMatchObject({ status: "partial", collected_bytes: 3, collected_count: 1,
      files: [{ status: "complete", size_bytes: 3 }, { status: "failed", error: expect.stringContaining("limit") }] });
    expect((await store.list("tenant", "session")).map((a) => a.relative_path)).toEqual(["a.bin"]);
  });
  it("bounds teardown when it joins an already running manual collection", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-output-teardown-")); roots.push(root);
    const scope = { tenantId: "tenant", sessionId: "session", environmentId: "env", sandboxId: "sandbox", generation: 1 };
    let inventoryStarted!: () => void;
    const started = new Promise<void>((resolve) => { inventoryStarted = resolve; });
    let finishInventory!: (entries: []) => void;
    const collector = new NodeOutputCollections(root, {
      inventory: async () => { inventoryStarted(); return new Promise<[]>((resolve) => { finishInventory = resolve; }); },
      collect: async () => { throw new Error("not reached"); },
    }, { timeout_ms: 120_000 });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const manual = collector.collect(scope, "manual");
    try {
      await started;
      let result: Awaited<typeof manual> | undefined;
      const teardown = collector.collect(scope, "teardown").then((report) => { result = report; });
      await vi.advanceTimersByTimeAsync(10_001);
      // Flush the real filesystem writes that persist the terminal report.
      await vi.waitFor(() => expect(result?.status).toBe("failed"), { timeout: 1000 });
      expect(result?.error).toContain("teardown");
      expect(await manual).toEqual(result);
      await teardown;
      finishInventory([]);
      expect(await collector.read("tenant", "session")).toMatchObject({ status: "failed", error: expect.stringContaining("teardown") });
    } finally {
      finishInventory([]);
      await manual;
      vi.useRealTimers();
    }
  });
  it("recovers an interrupted persisted report and bounds a stalled worker", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-output-recovery-")); roots.push(root);
    const scope = { tenantId: "tenant", sessionId: "session", environmentId: "env", sandboxId: "sandbox", generation: 1 };
    const collector = new NodeOutputCollections(root, {
      inventory: async () => new Promise(() => {}),
      collect: async () => { throw new Error("not reached"); },
    }, { timeout_ms: 1000 });
    const dir = join(root, "tenant", "session", ".artifacts");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "collection.json"), JSON.stringify({ status: "running", reason: "manual", started_at: new Date().toISOString(), files: [], collected_count: 0, attempt: 1 }));
    const recovered = await collector.read("tenant", "session");
    expect(recovered).toMatchObject({ status: "failed", error: expect.stringContaining("interrupted") });
    expect(JSON.parse(await readFile(join(dir, "collection.json"), "utf8"))).toEqual(recovered);
    expect(await collector.read("tenant", "session")).toEqual(recovered);
    const result = await collector.collect(scope, "teardown");
    expect(result).toMatchObject({ status: "failed", attempt: 2, error: expect.stringContaining("time limit") });
    expect(result.finished_at).toBeDefined();
  });
  it("counts every discovered file, retains partial results and retries without losing revisions", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-output-collection-")); roots.push(root);
    const attempts = new Map<string, number>();
    const collector = new NodeOutputCollections(root, {
      inventory: async () => [
        { relative_path: "a.bin", size_bytes: 2 },
        { relative_path: "b.bin", size_bytes: 2 },
        { relative_path: "c.bin", size_bytes: 9 },
      ],
      collect: async (_scope, path) => {
        attempts.set(path, (attempts.get(path) ?? 0) + 1);
        if (path === "b.bin" && attempts.get(path) === 1) throw new Error("transfer interrupted");
        return { id: `artifact-${path}`, filename: path, relative_path: path, size_bytes: 2, sha256: "hash", sandbox_generation: 1, collection_status: "complete" };
      },
    }, { max_files: 2, max_total_bytes: 4, max_file_bytes: 4, timeout_ms: 5_000, retries: 0 });
    const scope = { tenantId: "tenant", sessionId: "session", environmentId: "env", sandboxId: "sandbox", generation: 1 };
    const first = await collector.collect(scope, "manual");
    expect(first).toMatchObject({ status: "partial", discovered_count: 3, discovered_bytes: 13, collected_count: 1, collected_bytes: 2, attempt: 1 });
    expect(first.files.map((file) => [file.relative_path, file.status])).toEqual([["a.bin", "complete"], ["b.bin", "failed"], ["c.bin", "skipped"]]);
    expect(first.files[1]?.error).toContain("interrupted");
    expect((await collector.read("tenant", "session"))?.status).toBe("partial");
    const retry = await collector.collect(scope, "manual");
    expect(retry).toMatchObject({ status: "partial", collected_count: 2, attempt: 2 });
    expect(attempts.get("a.bin")).toBe(2);
    const lost = await collector.unavailable(scope, "teardown", "Session has no live sandbox");
    expect(lost).toMatchObject({ status: "failed", sandbox_unavailable: true, attempt: 3 });
  });
});

describe("artifact retention", () => {
  it("expires complete bytes and incomplete staging while leaving unrelated outputs", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-output-retention-")); roots.push(root);
    const store = new NodeSessionArtifactStore(root, { maxBytes: 4, ttlMs: 1000 });
    const scope = { tenantId: "tenant", sessionId: "session", environmentId: "env", sandboxId: "sandbox", generation: 1, workId: "work-1" };
    await store.begin({ ...scope, relativePath: "report.bin", size: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e" });
    await store.append(scope, 0, new Uint8Array([0, 255, 42, 10]));
    const artifact = await store.complete(scope);
    await writeFile(join(root, "tenant", "session", "legacy.txt"), "retained");
    await store.begin({ ...scope, workId: "work-2", relativePath: "interrupted.bin", size: 4, sha256: artifact.sha256 });
    expect(await store.read("tenant", "session", artifact.id)).not.toBeNull();
    expect(await store.sweepExpired(Date.now() + 2000)).toBeGreaterThan(0);
    expect(await store.read("tenant", "session", artifact.id)).toBeNull();
    expect(await store.list("tenant", "session")).toEqual([]);
    expect(await readFile(join(root, "tenant", "session", "legacy.txt"), "utf8")).toBe("retained");
    expect((await readdir(join(root, "tenant", "session", ".artifacts"))).filter((name) => name.endsWith(".part"))).toEqual([]);
  });
});
