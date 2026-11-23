import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store";
import { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import { InMemoryEnvironmentWorkRepo, SequentialIds, SequentialSecrets } from "@open-managed-agents/execution-plane/test-fakes";
import { OpenSandboxSessionRunner, writeOpenSandboxFiles } from "../../sandbox-worker/src/opensandbox-session-runner.js";
import { NodeSessionFileMounter } from "../src/lib/node-session-file-mounter.js";
import { RemoteSandboxProvider } from "../src/lib/remote-sandbox-provider.js";
import { mountSkillFiles } from "../src/lib/skill-file-mounter.js";
import type { SandboxOperationResult, SqlSandboxOperationResultStore } from "../src/lib/sandbox-operation-store.js";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("OpenSandbox attachment and skill transport", () => {
  it.each([true, false])("runs the real mount/queue/worker path with batch support=%s", async (batchSupport) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const scope = { tenantId: "t", environmentId: "e", sessionId: "s" };
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo(), ids: new SequentialIds(), secrets: new SequentialSecrets() });
    const results = new Map<string, SandboxOperationResult>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const workId = /\/work\/([^/]+)\/result$/.exec(url)?.[1];
      if (!workId) throw new Error("Unexpected worker report");
      results.set(workId, { ...scope, workId, ok: body.ok, resultText: body.result ?? null, errorText: body.error ?? null, reportedAt: new Date().toISOString() });
      return new Response(null, { status: 202 });
    }));
    const written = new Map<string, Uint8Array>();
    const sdk = { files: {
      createDirectories: vi.fn(async () => {}),
      writeFiles: vi.fn(async (entries: Array<{ path: string; data: Uint8Array }>) => { for (const entry of entries) written.set(entry.path, entry.data); }),
    } };
    const connection = {
      sandboxId: "sb", sandboxName: "oma-s-g1", exec: async () => "", readFile: async () => "",
      writeFile: async (path: string, bytes: Uint8Array) => writeOpenSandboxFiles(sdk as never, [{ path, bytes }]),
      writeFiles: async (files: readonly { path: string; bytes: Uint8Array }[]) => writeOpenSandboxFiles(sdk as never, files),
      destroy: async () => {}, close: vi.fn(async () => {}),
    };
    const connect = vi.fn(async () => connection);
    const runner = new OpenSandboxSessionRunner({ client: { create: async () => connection, connect, destroy: async () => {} }, controlPlaneUrl: "https://oma.test", environmentKey: "test-env", workerName: "w", image: "test" });
    const provider = new RemoteSandboxProvider({
      provider: "opensandbox", image: "test", homeDir: "/sandbox", work, pollMs: 10,
      supportsBatchWrite: async () => batchSupport, findLiveSandbox: async () => null,
      results: { get: async ({ workId }) => results.get(workId) ?? null } as SqlSandboxOperationResultStore,
    });
    const { executor } = await provider.attach({ ...scope, handle: { provider: "opensandbox", sandbox_id: "sb", generation: 1 } });
    const files = Array.from({ length: 4 }, (_, i) => ({ id: `file-${i}`, filename: `input-${i}.bin`, media_type: "application/octet-stream", r2_key: `blob-${i}` }));
    const blobs = new InMemoryBlobStore();
    for (const file of files) await blobs.put(file.r2_key, new Uint8Array([0, 255]));
    const mounter = new NodeSessionFileMounter({
      ...scope, blobs, sessions: { listResources: async () => [] },
      files: { list: async () => files as never, get: async ({ fileId }) => (files.find((file) => file.id === fileId) ?? null) as never },
    });
    let finished = false;
    const preparing = (async () => {
      await mounter.sync(executor);
      await mountSkillFiles({ sandbox: executor, skillDir: "/sandbox/.skills/demo", files: Array.from({ length: 20 }, (_, i) => ({ filename: i ? `${i}.bin` : "SKILL.md", bytes: new Uint8Array([i, 255]) })) });
    })().finally(() => { finished = true; });
    const workTypes: string[] = [];
    const deadline = Date.now() + 3_000;
    while (!finished && Date.now() < deadline) {
      const item = await work.poll({ tenantId: "t", environmentId: "e", workerId: "w", workTypes: ["sandbox.exec", "sandbox.write_file", "sandbox.write_files"] });
      if (!item) { await new Promise((resolve) => setTimeout(resolve, 1)); continue; }
      workTypes.push(item.data.type);
      await work.acknowledge({ tenantId: "t", environmentId: "e", workerId: "w", workId: item.id });
      const handle = await runner.open({ work: item, workerId: "w", signal: new AbortController().signal });
      const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
      await handle.runInput(input!, new AbortController().signal);
      await handle.close();
      await work.stop({ tenantId: "t", environmentId: "e", workId: item.id, force: true });
    }
    expect(finished).toBe(true);
    await preparing;
    expect(mounter.attachmentManifest()).toHaveLength(4);
    expect(written.size).toBe(24);
    for (let i = 0; i < 4; i++) {
      expect(written.get(`/sandbox/session/uploads/input-${i}.bin`)).toEqual(new Uint8Array([0, 255]));
    }
    for (let i = 0; i < 20; i++) {
      expect(written.get(`/sandbox/.skills/demo/${i ? `${i}.bin` : "SKILL.md"}`)).toEqual(new Uint8Array([i, 255]));
    }
    expect(workTypes.filter((type) => type === "sandbox.write_files")).toHaveLength(batchSupport ? 2 : 0);
    expect(workTypes.filter((type) => type === "sandbox.write_file")).toHaveLength(batchSupport ? 0 : 24);
    expect(sdk.files.writeFiles).toHaveBeenCalledTimes(batchSupport ? 2 : 24);
    expect(connect).toHaveBeenCalledTimes(workTypes.length);
    expect(connection.close).toHaveBeenCalledTimes(workTypes.length);
  });
});
