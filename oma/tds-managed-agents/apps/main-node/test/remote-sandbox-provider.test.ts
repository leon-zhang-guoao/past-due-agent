import { describe, expect, it, vi } from "vitest";
import { EnvironmentWorkService, SANDBOX_DNS_METADATA_KEY, type SandboxDnsRequirement } from "@open-managed-agents/execution-plane";
import {
  InMemoryEnvironmentWorkRepo,
  SequentialIds,
  SequentialSecrets,
} from "@open-managed-agents/execution-plane/test-fakes";
import {
  EnvironmentSandboxProvider,
  RemoteSandboxProvider,
} from "../src/lib/remote-sandbox-provider.js";
import type { ManagedSandboxProvider } from "@open-managed-agents/sandbox";
import type {
  SandboxOperationResult,
  SqlSandboxOperationResultStore,
} from "../src/lib/sandbox-operation-store.js";

describe("RemoteSandboxProvider", () => {
  it("pins a verified DNS requirement and refuses exec after failover without blocking destruction", async () => {
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo(), ids: new SequentialIds(), secrets: new SequentialSecrets() });
    const results = new Map<string, SandboxOperationResult>();
    const requirement: SandboxDnsRequirement = { deployment_id: "corp", profile_id: "primary", revision: "1",
      checks: [{ hostname: "dns-health.corp.example", expected_cidrs: ["10.20.0.0/16"] }] };
    let active = requirement;
    const beforeDestroy = vi.fn(async () => {});
    const scope = { tenantId: "t", environmentId: "e", sessionId: "s" };
    const provider = new RemoteSandboxProvider({ provider: "opensandbox", image: "test", work, pollMs: 1,
      resolveDnsRequirement: async () => active,
      beforeDestroy,
      results: { get: async ({ workId }) => results.get(workId) ?? null } as SqlSandboxOperationResultStore,
      findLiveSandbox: async () => null });
    const pending = provider.create({ ...scope, generation: 1 });
    let check: Awaited<ReturnType<typeof work.poll>> = null;
    await vi.waitFor(async () => {
      check = await work.poll({ ...scope, workerId: "worker", workTypes: ["sandbox.dns_check"] });
      expect(check).not.toBeNull();
    });
    expect(check!.data).toMatchObject({ type: "sandbox.dns_check", verify_only: false, requirement });
    const dns = { requirement, sandbox_id: "sb", generation: 1, checked_at: new Date().toISOString(), method: "getent_ahostsv4",
      answers: [{ hostname: requirement.checks[0].hostname, addresses: ["10.20.1.1"] }] };
    results.set(check!.id, result({ workId: check!.id, resultText: JSON.stringify({ provider: "opensandbox", sandbox_id: "sb", generation: 1, dns }) }));
    const connection = await pending;
    expect(connection.handle.metadata?.[SANDBOX_DNS_METADATA_KEY]).toBe(JSON.stringify(requirement));
    active = { ...requirement, profile_id: "standby" };
    await expect(connection.executor.exec("echo must-not-run")).rejects.toThrow("binding_mismatch");
    expect(await work.poll({ ...scope, workerId: "worker", workTypes: ["sandbox.exec"] })).toBeNull();
    await expect(provider.attach({ ...scope, handle: connection.handle })).rejects.toThrow("binding_mismatch");
    const destroying = provider.destroy({ ...scope, handle: connection.handle });
    await vi.waitFor(() => expect(beforeDestroy).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "s", handle: connection.handle })));
    let destroy: Awaited<ReturnType<typeof work.poll>> = null;
    await vi.waitFor(async () => {
      destroy = await work.poll({ ...scope, workerId: "worker", workTypes: ["sandbox.destroy"] });
      expect(destroy).not.toBeNull();
    });
    expect(destroy?.data).toMatchObject({ type: "sandbox.destroy", sandbox_id: "sb" });
    results.set(destroy!.id, result({ workId: destroy!.id, resultText: "destroyed" }));
    await destroying;
  });
  it("uses one work item for a capable OpenSandbox worker, retaining bytes and generation", async () => {
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo(), ids: new SequentialIds(), secrets: new SequentialSecrets() });
    const results = new Map<string, SandboxOperationResult>();
    const supportsBatchWrite = vi.fn(async () => true);
    const provider = new RemoteSandboxProvider({
      provider: "opensandbox", image: "test", work, supportsBatchWrite, pollMs: 10,
      results: { get: async ({ workId }) => results.get(workId) ?? null } as SqlSandboxOperationResultStore,
      findLiveSandbox: async () => null,
    });
    const { executor } = await provider.attach({ tenantId: "t", environmentId: "e", sessionId: "s", handle: { provider: "opensandbox", sandbox_id: "sb", generation: 7 } });
    const pending = executor.writeFilesBytes!([{ path: "/a", bytes: new Uint8Array([0, 255, 1]) }, { path: "/empty", bytes: new Uint8Array() }]);
    await vi.waitFor(() => expect(supportsBatchWrite).toHaveBeenCalled());
    const batch = await work.poll({ tenantId: "t", environmentId: "e", workerId: "new", workTypes: ["sandbox.write_files"] });
    expect(batch?.data).toMatchObject({ type: "sandbox.write_files", sandbox_id: "sb", generation: 7, files: [{ path: "/a", content_base64: "AP8B" }, { path: "/empty", content_base64: "" }] });
    expect(await work.poll({ tenantId: "t", environmentId: "e", workerId: "old", workTypes: ["sandbox.write_file"] })).toBeNull();
    results.set(batch!.id, result({ workId: batch!.id, resultText: "written" }));
    await expect(pending).resolves.toBeUndefined();
  });

  it("falls back to single-file work when no online worker supports batches", async () => {
    const work = new EnvironmentWorkService({ repo: new InMemoryEnvironmentWorkRepo(), ids: new SequentialIds(), secrets: new SequentialSecrets() });
    const results = new Map<string, SandboxOperationResult>();
    const provider = new RemoteSandboxProvider({
      provider: "opensandbox", image: "test", work, supportsBatchWrite: async () => false, pollMs: 10,
      results: { get: async ({ workId }) => results.get(workId) ?? null } as SqlSandboxOperationResultStore,
      findLiveSandbox: async () => null,
    });
    const { executor } = await provider.attach({ tenantId: "t", environmentId: "e", sessionId: "s", handle: { provider: "opensandbox", sandbox_id: "sb", generation: 7 } });
    const pending = executor.writeFilesBytes!([{ path: "/a", bytes: new Uint8Array([255]) }, { path: "/empty", bytes: new Uint8Array() }]);
    for (const path of ["/a", "/empty"]) {
      let single: Awaited<ReturnType<typeof work.poll>> = null;
      await vi.waitFor(async () => {
        single = await work.poll({ tenantId: "t", environmentId: "e", workerId: "old", workTypes: ["sandbox.write_file"] });
        expect(single).not.toBeNull();
      });
      expect(single!.data).toMatchObject({ type: "sandbox.write_file", path });
      results.set(single!.id, result({ workId: single!.id, resultText: path }));
      await work.stop({ tenantId: "t", environmentId: "e", workId: single!.id, force: true });
    }
    await expect(pending).resolves.toBeUndefined();
    expect(await work.poll({ tenantId: "t", environmentId: "e", workerId: "new", workTypes: ["sandbox.write_files"] })).toBeNull();
  });

  it("does not expose native batches for OpenShell", async () => {
    const provider = new RemoteSandboxProvider({
      provider: "openshell", image: "test", work: {} as EnvironmentWorkService, results: {} as SqlSandboxOperationResultStore,
      supportsBatchWrite: async () => true, findLiveSandbox: async () => null,
    });
    const { executor } = await provider.attach({ tenantId: "t", environmentId: "e", sessionId: "s", handle: { provider: "openshell", sandbox_id: "sb", generation: 1 } });
    expect(executor.writeFilesBytes).toBeUndefined();
  });

  it("waits for an exec's requested timeout beyond the provider default", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const results = new Map<string, SandboxOperationResult>();
    const provider = new RemoteSandboxProvider({
      provider: "openshell", image: "test", work,
      results: { get: async ({ workId }: { workId: string }) => results.get(workId) ?? null } as SqlSandboxOperationResultStore,
      timeoutMs: 30, pollMs: 1, findLiveSandbox: async () => null,
    });
    const creating = provider.create({ tenantId: "t", environmentId: "e", sessionId: "s", generation: 1 });
    const createWork = await work.poll({ tenantId: "t", environmentId: "e", workerId: "w", workTypes: ["sandbox.create"] });
    results.set(createWork!.id, result({ workId: createWork!.id, resultText: JSON.stringify({ sandbox_id: "sb", provider: "openshell", generation: 1 }) }));
    const { executor } = await creating;
    const pending = executor.exec("long-running command", 1_000);
    const execWork = await work.poll({ tenantId: "t", environmentId: "e", workerId: "w", workTypes: ["sandbox.exec"] });
    await new Promise((resolve) => setTimeout(resolve, 75));
    results.set(execWork!.id, result({ workId: execWork!.id, resultText: "done" }));
    await expect(pending).resolves.toBe("done");
  });

  it("creates a sandbox through environment work and executes through the remote executor", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const results = new Map<string, SandboxOperationResult>();
    const resultStore = {
      get: async ({ workId }: { workId: string }) => results.get(workId) ?? null,
    } as unknown as SqlSandboxOperationResultStore;
    const provider = new RemoteSandboxProvider({
      provider: "openshell",
      image: "ant-worker:1.9.2",
      work,
      results: resultStore,
      timeoutMs: 100,
      pollMs: 1,
      homeDir: "/sandbox",
      findLiveSandbox: async () => null,
    });
    expect(provider.capabilities).toEqual({
      isolation: "container",
      durableAttach: true,
      durableCheckpoint: false,
      networkPolicy: true,
    });

    const createPromise = provider.create({
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
      generation: 1,
    });
    const createWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.create"],
    });
    expect(createWork?.data).toMatchObject({
      type: "sandbox.create",
      id: "session-1",
      provider: "openshell",
      generation: 1,
    });
    results.set(createWork!.id, result({
      workId: createWork!.id,
      resultText: JSON.stringify({
        sandbox_id: "oma-session-1-g1",
        provider: "openshell",
        generation: 1,
      }),
    }));

    const connection = await createPromise;
    expect(connection.handle).toEqual({
      provider: "openshell",
      sandbox_id: "oma-session-1-g1",
      generation: 1,
    });
    expect(connection.executor.getHomeDir?.()).toBe("/sandbox");

    const execPromise = connection.executor.exec("echo hello", 1000);
    const execWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.exec"],
    });
    expect(execWork?.data).toMatchObject({
      type: "sandbox.exec",
      sandbox_id: "oma-session-1-g1",
      command: "echo hello",
      timeout_ms: 1000,
    });
    results.set(execWork!.id, result({
      workId: execWork!.id,
      resultText: "hello\n",
    }));

    await expect(execPromise).resolves.toBe("hello\n");
    await work.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: execWork!.id,
      force: true,
    });

    const interruptedExec = connection.executor.exec("sleep 60", 60_000);
    const interruptedWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.exec"],
    });
    expect(interruptedWork?.data).toMatchObject({
      type: "sandbox.exec",
      command: "sleep 60",
    });
    await connection.executor.interrupt?.();
    await expect(interruptedExec).rejects.toMatchObject({
      name: "AbortError",
      message: "remote sandbox operation interrupted",
    });
    expect(await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker-2",
      workTypes: ["sandbox.exec"],
    })).toBeNull();

    const readBytesPromise = connection.executor.readFileBytes?.("/workspace/a.bin");
    const readWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.exec"],
    });
    expect(readWork?.data).toMatchObject({
      type: "sandbox.exec",
      command: expect.stringContaining("base64"),
    });
    results.set(readWork!.id, result({
      workId: readWork!.id,
      resultText: Buffer.from("bytes").toString("base64"),
    }));
    await expect(readBytesPromise).resolves.toEqual(Buffer.from("bytes"));
    await work.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: readWork!.id,
      force: true,
    });

    const writeBytesPromise = connection.executor.writeFileBytes?.(
      "/mnt/session/uploads/file-1",
      new Uint8Array([0, 1, 2, 255]),
    );
    const writeWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.write_file"],
    });
    expect(writeWork?.data).toMatchObject({
      type: "sandbox.write_file",
      sandbox_id: "oma-session-1-g1",
      path: "/mnt/session/uploads/file-1",
      content_base64: Buffer.from([0, 1, 2, 255]).toString("base64"),
    });
    results.set(writeWork!.id, result({
      workId: writeWork!.id,
      resultText: "/mnt/session/uploads/file-1",
    }));
    await expect(writeBytesPromise).resolves.toBe("/mnt/session/uploads/file-1");
    await work.stop({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workId: writeWork!.id,
      force: true,
    });

    const destroyPromise = connection.executor.destroy?.();
    const destroyWork = await work.poll({
      tenantId: "tenant-1",
      environmentId: "env-1",
      workerId: "sandbox-worker",
      workTypes: ["sandbox.destroy"],
    });
    expect(destroyWork?.data).toMatchObject({
      type: "sandbox.destroy",
      sandbox_id: "oma-session-1-g1",
      operation_id: expect.any(String),
    });
    results.set(destroyWork!.id, result({
      workId: destroyWork!.id,
      resultText: "destroyed",
    }));
    await expect(destroyPromise).resolves.toBeUndefined();
  });
});

describe("EnvironmentSandboxProvider", () => {
  it("routes Quick Start to subprocess and isolated environments to the remote provider", async () => {
    const local = fakeManagedProvider("subprocess");
    const remote = fakeManagedProvider("openshell");
    const provider = new EnvironmentSandboxProvider({
      executionMode: "external",
      local,
      remote,
      allowLocalSubprocess: true,
      resolveEnvironmentType: async ({ environmentId }) =>
        environmentId === "env-quick-start" ? "local_subprocess" : "isolated_sandbox",
    });

    await provider.create({ tenantId: "tenant-1", environmentId: "env-quick-start", sessionId: "sess-local", generation: 1 });
    await provider.create({ tenantId: "tenant-1", environmentId: "env-openshell", sessionId: "sess-remote", generation: 1 });

    expect(local.create).toHaveBeenCalledOnce();
    expect(remote.create).toHaveBeenCalledOnce();
  });

  it("rejects isolated environments when external execution is disabled", async () => {
    const provider = new EnvironmentSandboxProvider({
      executionMode: "embedded",
      local: fakeManagedProvider("subprocess"),
      remote: fakeManagedProvider("openshell"),
      allowLocalSubprocess: true,
      resolveEnvironmentType: async () => "isolated_sandbox",
    });

    await expect(provider.create({
      tenantId: "tenant-1",
      environmentId: "env-openshell",
      sessionId: "sess-remote",
      generation: 1,
    })).rejects.toThrow("OMA_EXECUTION_MODE=external");
  });
});

function fakeManagedProvider(name: string): ManagedSandboxProvider & { create: ReturnType<typeof vi.fn> } {
  const executor = { exec: async () => "" } as never;
  return {
    name,
    capabilities: { isolation: "container", durableAttach: true, durableCheckpoint: false, networkPolicy: true },
    create: vi.fn(async (input: { sessionId: string; generation: number }) => ({
      handle: { provider: name, sandbox_id: `${name}:${input.sessionId}`, generation: input.generation },
      executor,
    })),
    attach: async () => ({ handle: { provider: name, sandbox_id: `${name}:attached`, generation: 1 }, executor }),
    health: async () => ({ status: "healthy" as const }),
    checkpoint: async () => null,
    restore: async () => ({ handle: { provider: name, sandbox_id: `${name}:restored`, generation: 1 }, executor }),
    destroy: async () => {},
  };
}

function result(input: {
  workId: string;
  resultText: string;
}): SandboxOperationResult {
  return {
    workId: input.workId,
    tenantId: "tenant-1",
    environmentId: "env-1",
    sessionId: "session-1",
    ok: true,
    resultText: input.resultText,
    errorText: null,
    reportedAt: "2026-07-15T00:00:00.000Z",
  };
}
