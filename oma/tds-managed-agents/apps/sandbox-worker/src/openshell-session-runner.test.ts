import { describe, expect, it, vi } from "vitest";
import type { PolledEnvironmentWork } from "@open-managed-agents/execution-plane";
import type { ManagedSandboxProvider, SandboxExecutor } from "@open-managed-agents/sandbox";
import { OpenShellSessionRunner, parseSandboxCommand } from "./openshell-session-runner.js";

describe("OpenShellSessionRunner", () => {
  it("provisions on the worker and runs the assignment command inside the sandbox", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const setEnvVars = vi.fn(async () => {});
    const execChecked = vi.fn(async () => "ok");
    const checkpoint = vi.fn(async () => null);
    const create = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ setEnvVars, execChecked }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ create, checkpoint }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
      command: ["/opt/oma/session-run", "--once"],
    });
    const handle = await runner.open({
      work: assignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    expect(input?.type).toBe("session.assignment");
    await handle.runInput(input!, new AbortController().signal);
    await handle.checkpoint();

    expect(create).toHaveBeenCalledWith({
      tenantId: "worker:env_general", environmentId: "env_general",
      sessionId: "session-1", generation: 1,
    });
    expect(setEnvVars).toHaveBeenCalledWith(expect.objectContaining({
      OMA_BASE_URL: "https://oma.internal", OMA_WORK_ID: "work-1",
      OMA_WORK_SECRET: "secret-1", OMA_SESSION_ID: "session-1",
      OMA_ENVIRONMENT_ID: "env_general", OMA_WORKER_ID: "sandbox-node-7",
    }));
    expect(execChecked).toHaveBeenCalledWith(
      "'/opt/oma/session-run' '--once'",
      { signal: expect.any(AbortSignal) },
    );
    expect(checkpoint).toHaveBeenCalledOnce();
    expect(reportFetch).toHaveBeenCalledWith(
      "https://oma.internal/v1/environments/env_general/sandboxes/report",
      expect.objectContaining({ method: "POST" }),
    );
    expect(reportHeaders(reportFetch).at(0)).toMatchObject({
      "anthropic-worker-id": "sandbox-node-7",
      "oma-worker-name": "sandbox-node-7",
      "x-api-key": "env-key",
    });
  });

  it("fails explicitly without a sandbox command and reports a session error", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const exec = vi.fn(async () => "ok");
    const create = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ exec }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ create }), controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: assignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await expect(handle.runInput(input!, new AbortController().signal)).rejects.toThrow(
      "OMA_SANDBOX_COMMAND_JSON is required",
    );
    expect(create).toHaveBeenCalledOnce();
    expect(exec).not.toHaveBeenCalled();
    expect(reportFetch).toHaveBeenCalledWith(
      "https://oma.internal/v1/environments/env_general/work/work-1/failure",
      expect.objectContaining({ method: "POST" }),
    );
    expect(lastReportBody(reportFetch)).toMatchObject({
      session_id: "session-1",
      error: "sandbox_worker_execution_failed",
    });
  });

  it("destroys the sandbox and reports exited when a session assignment closes", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const destroy = vi.fn(async () => {});
    const create = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ setEnvVars: async () => {}, execChecked: async () => "ok" }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ create, destroy }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
      command: ["true"],
    });
    const handle = await runner.open({
      work: assignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });

    await handle.close();

    expect(destroy).toHaveBeenCalledWith(expect.objectContaining({
      handle: expect.objectContaining({ sandbox_id: "oma-session-1-g1" }),
    }));
    const bodies = reportBodies(reportFetch);
    expect(bodies).toContainEqual(expect.objectContaining({
      sandbox_id: "oma-session-1-g1",
      status: "exited",
    }));
  });

  it("processes a control-plane sandbox destroy assignment without creating a sandbox", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const create = vi.fn();
    const destroy = vi.fn(async () => {});
    const runner = new OpenShellSessionRunner({
      provider: provider({ create, destroy }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: destroyAssignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(create).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledWith({
      tenantId: "worker:env_general",
      environmentId: "env_general",
      sessionId: "session-1",
      handle: {
        provider: "openshell",
        sandbox_id: "oma-session-1-g1",
        generation: 1,
      },
    });
    const bodies = reportBodies(reportFetch);
    expect(bodies).toContainEqual(expect.objectContaining({
      sandbox_id: "oma-session-1-g1",
      status: "exited",
    }));
    expect(bodies).toContainEqual(expect.objectContaining({
      session_id: "session-1",
      ok: true,
      result: "destroyed",
    }));
  });

  it("creates a sandbox for a control-plane create assignment and reports the handle", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const create = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({}),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ create }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: createAssignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(create).toHaveBeenCalledWith({
      tenantId: "worker:env_general",
      environmentId: "env_general",
      sessionId: "session-1",
      generation: 1,
    });
    const bodies = reportBodies(reportFetch);
    expect(bodies).toContainEqual(expect.objectContaining({
      sandbox_id: "oma-session-1-g1",
      status: "running",
    }));
    expect(bodies).toContainEqual(expect.objectContaining({
      session_id: "session-1",
      ok: true,
      result: JSON.stringify({
        sandbox_id: "oma-session-1-g1",
        provider: "openshell",
        generation: 1,
      }),
    }));
  });

  it("retries a transient socket close while reporting a created sandbox", async () => {
    const socketCause = Object.assign(new Error("other side closed"), {
      code: "UND_ERR_SOCKET",
    });
    const socketError = Object.assign(new TypeError("fetch failed"), {
      cause: socketCause,
    });
    const reportFetch = vi.fn()
      .mockRejectedValueOnce(socketError)
      .mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const runner = new OpenShellSessionRunner({
      provider: provider({
        create: async () => ({
          handle: {
            provider: "openshell",
            sandbox_id: "oma-session-1-g1",
            generation: 1,
          },
          executor: executor({}),
        }),
      }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: createAssignment(),
      workerId: "sandbox-node-7",
      signal: new AbortController().signal,
    });
    const input = await handle.nextInput({
      signal: new AbortController().signal,
      waitMs: 0,
    });

    await expect(
      handle.runInput(input!, new AbortController().signal),
    ).resolves.toBeUndefined();
    expect(reportFetch).toHaveBeenCalledTimes(3);
    expect(lastReportBody(reportFetch)).toMatchObject({
      session_id: "session-1",
      ok: true,
    });
  });

  it("executes a sandbox operation against an attached sandbox and reports output", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const execChecked = vi.fn(async () => "hello\n");
    const attach = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ execChecked }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ attach }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: execAssignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(attach).toHaveBeenCalledWith({
      tenantId: "worker:env_general",
      environmentId: "env_general",
      sessionId: "session-1",
      handle: {
        provider: "openshell",
        sandbox_id: "oma-session-1-g1",
        generation: 1,
      },
    });
    expect(execChecked).toHaveBeenCalledWith("echo hello", {
      timeoutMs: 1000,
      signal: expect.any(AbortSignal),
    });
    expect(lastReportBody(reportFetch)).toMatchObject({
      session_id: "session-1",
      ok: true,
      result: "hello\n",
    });
    expect(reportHeaders(reportFetch).at(-1)).toMatchObject({
      "anthropic-worker-id": "sandbox-node-7",
      "oma-worker-name": "sandbox-node-7",
      "x-api-key": "env-key",
    });
  });

  it("writes sandbox operation content as binary-safe bytes", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const writeFileBytes = vi.fn(async (path: string) => path);
    const attach = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ writeFileBytes }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ attach }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
    });
    const handle = await runner.open({
      work: writeFileAssignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(writeFileBytes).toHaveBeenCalledWith(
      "/mnt/session/uploads/file-1",
      new Uint8Array([0, 1, 2, 255]),
    );
    expect(lastReportBody(reportFetch)).toMatchObject({
      session_id: "session-1",
      ok: true,
      result: "/mnt/session/uploads/file-1",
    });
  });

  it("propagates sandbox command failure instead of completing the work", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const execChecked = vi.fn(async () => {
      throw new Error("OpenShell command failed (exit 9)");
    });
    const create = vi.fn(async () => ({
      handle: { provider: "openshell", sandbox_id: "oma-session-1-g1", generation: 1 },
      executor: executor({ setEnvVars: async () => {}, execChecked }),
    }));
    const runner = new OpenShellSessionRunner({
      provider: provider({ create }),
      controlPlaneUrl: "https://oma.internal",
      environmentKey: "env-key",
      workerName: "sandbox-node-7",
      image: "ant-worker:1.9.2",
      command: ["false"],
    });
    const handle = await runner.open({
      work: assignment(), workerId: "sandbox-node-7", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await expect(
      handle.runInput(input!, new AbortController().signal),
    ).rejects.toThrow("exit 9");

    await handle.close();

    expect(lastReportBody(reportFetch)).toMatchObject({
      sandbox_id: "oma-session-1-g1",
      status: "failed",
    });
  });
});

describe("parseSandboxCommand", () => {
  it("accepts JSON argv and rejects shell strings", () => {
    expect(parseSandboxCommand('["node","worker.mjs"]')).toEqual(["node", "worker.mjs"]);
    expect(parseSandboxCommand(undefined)).toBeUndefined();
    expect(() => parseSandboxCommand('"node worker.mjs"')).toThrow("OMA_SANDBOX_COMMAND_JSON");
  });
});

function assignment(): PolledEnvironmentWork {
  return {
    type: "work", id: "work-1", lease_epoch: 4, environment_id: "env_general",
    data: { type: "session", id: "session-1" }, state: "starting", metadata: {},
    secret: "secret-1", created_at: "2026-07-13T00:00:00.000Z",
    acknowledged_at: "2026-07-13T00:00:01.000Z", started_at: null,
    latest_heartbeat_at: null, stop_requested_at: null, stopped_at: null,
  };
}

function destroyAssignment(): PolledEnvironmentWork {
  return {
    ...assignment(),
    data: {
      type: "sandbox.destroy",
      id: "session-1",
      operation_id: "op-destroy",
      sandbox_id: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
    },
  };
}

function createAssignment(): PolledEnvironmentWork {
  return {
    ...assignment(),
    data: {
      type: "sandbox.create",
      id: "session-1",
      operation_id: "op-create",
      provider: "openshell",
      generation: 1,
    },
  };
}

function execAssignment(): PolledEnvironmentWork {
  return {
    ...assignment(),
    data: {
      type: "sandbox.exec",
      id: "session-1",
      operation_id: "op-exec",
      sandbox_id: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
      command: "echo hello",
      timeout_ms: 1000,
    },
  };
}

function writeFileAssignment(): PolledEnvironmentWork {
  return {
    ...assignment(),
    data: {
      type: "sandbox.write_file",
      id: "session-1",
      operation_id: "op-write",
      sandbox_id: "oma-session-1-g1",
      provider: "openshell",
      generation: 1,
      path: "/mnt/session/uploads/file-1",
      content_base64: Buffer.from([0, 1, 2, 255]).toString("base64"),
    },
  };
}

function executor(overrides: Partial<SandboxExecutor>): SandboxExecutor {
  return { exec: async () => "", readFile: async () => "", writeFile: async (path) => path, ...overrides };
}

function provider(overrides: Partial<ManagedSandboxProvider>): ManagedSandboxProvider {
  return {
    name: "openshell",
    capabilities: { isolation: "container", durableAttach: true, durableCheckpoint: false, networkPolicy: true },
    create: async () => { throw new Error("not implemented"); },
    attach: async () => { throw new Error("not implemented"); },
    health: async () => ({ status: "missing" }), checkpoint: async () => null,
    restore: async () => { throw new Error("not implemented"); }, destroy: async () => {},
    ...overrides,
  };
}

function lastReportBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  return reportBodies(fetchMock).at(-1) ?? {};
}

function reportBodies(fetchMock: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> {
  const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
  return calls.map(([, init]) => {
    const body = init.body;
    if (typeof body !== "string") throw new Error("missing report body");
    return JSON.parse(body) as Record<string, unknown>;
  });
}

function reportHeaders(fetchMock: ReturnType<typeof vi.fn>): Array<Record<string, string | null>> {
  const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
  return calls.map(([, init]) => {
    const headers = new Headers(init.headers);
    return {
      "anthropic-worker-id": headers.get("anthropic-worker-id"),
      "oma-worker-name": headers.get("oma-worker-name"),
      "x-api-key": headers.get("x-api-key"),
    };
  });
}
