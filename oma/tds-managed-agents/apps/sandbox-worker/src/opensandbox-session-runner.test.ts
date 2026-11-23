import { describe, expect, it, vi } from "vitest";
import type { PolledEnvironmentWork, SandboxDnsIdentity } from "@open-managed-agents/execution-plane";
import {
  OpenSandboxSessionRunner,
  ensureWorkingDirectory,
  ensureFileParentDirectory,
  writeOpenSandboxFiles,
  joinOpenSandboxLog,
  runOpenSandboxCommand,
  waitForOpenSandboxConnection,
  type OpenSandboxClient,
  type OpenSandboxConnection,
} from "./opensandbox-session-runner.js";

describe("joinOpenSandboxLog", () => {
  it("restores line boundaries omitted by adjacent OpenSandbox log events", () => {
    expect(joinOpenSandboxLog([
      { text: "/sandbox/files/file-id" },
      { text: "/sandbox/files/123.eml" },
    ])).toBe("/sandbox/files/file-id\n/sandbox/files/123.eml");
  });

  it("does not duplicate a newline already present in the stream", () => {
    expect(joinOpenSandboxLog([{ text: "first\n" }, { text: "second\n" }]))
      .toBe("first\nsecond\n");
  });
});

describe("OpenSandboxSessionRunner", () => {
  it("transfers bounded output chunks with worker authentication and reports only a completed artifact", async () => {
    const artifactId = `artifact-${"a".repeat(64)}`;
    const requests: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      if (url.endsWith("/begin")) return Response.json({ offset: 0 });
      if (url.endsWith("/chunk")) return Response.json({ offset: 4 });
      if (url.endsWith("/complete")) return Response.json({ id: artifactId });
      return new Response(null, { status: 202 });
    }));
    const connection = sandbox("osbx_123");
    vi.mocked(connection.exec)
      .mockResolvedValueOnce(JSON.stringify({ snapshot: "/sandbox/outputs/.oma-collect-abc", size: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e" }))
      .mockResolvedValueOnce("AP8qCg==")
      .mockResolvedValueOnce("");
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn() };
    const runner = createRunner(client);
    const assigned = work({ type: "sandbox.collect_output", id: "session-1", operation_id: "op-collect", sandbox_id: "osbx_123", provider: "opensandbox", generation: 2, relative_path: "report.bin" });
    const handle = await runner.open({ work: assigned, workerId: "worker-a", signal: new AbortController().signal });
    await handle.runInput((await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 }))!, new AbortController().signal);
    expect(requests.filter(({ url }) => url.endsWith("/chunk"))).toHaveLength(1);
    const chunk = requests.find(({ url }) => url.endsWith("/chunk"))!;
    expect(new Uint8Array(chunk.init.body as Uint8Array)).toEqual(Uint8Array.from([0, 255, 42, 10]));
    expect(new Headers(chunk.init.headers).get("x-api-key")).toBe("env-key");
    expect(new Headers(chunk.init.headers).get("oma-lease-epoch")).toBe("1");
    expect(requests.at(-1)?.init.body).toBe(JSON.stringify({ session_id: "session-1", ok: true, result: artifactId }));
    expect(connection.close).toHaveBeenCalledOnce();
  });

  it("does not complete an interrupted output transfer", async () => {
    const controller = new AbortController();
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      requests.push(url);
      if (url.endsWith("/begin")) { controller.abort("test interrupt"); return Response.json({ offset: 0 }); }
      return new Response(null, { status: 202 });
    }));
    const connection = sandbox("osbx_123");
    vi.mocked(connection.exec)
      .mockResolvedValueOnce(JSON.stringify({ snapshot: "/sandbox/outputs/.oma-collect-abc", size: 4, sha256: "f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e" }))
      .mockResolvedValueOnce("AP8qCg==")
      .mockResolvedValueOnce("");
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn() };
    const assigned = work({ type: "sandbox.collect_output", id: "session-1", operation_id: "op-collect", sandbox_id: "osbx_123", provider: "opensandbox", generation: 2, relative_path: "report.bin" });
    const handle = await createRunner(client).open({ work: assigned, workerId: "worker-a", signal: controller.signal });
    await expect(handle.runInput((await handle.nextInput({ signal: controller.signal, waitMs: 0 }))!, controller.signal)).rejects.toThrow("Output collection interrupted");
    expect(requests.some((url) => url.endsWith("/complete"))).toBe(false);
    expect(connection.close).toHaveBeenCalledOnce();
  });

  const requirement = { deployment_id: "corp", profile_id: "primary", revision: "1",
    checks: [{ hostname: "dns-health.corp.example", expected_cidrs: ["10.20.0.0/16"] }] };
  const dnsWork = (verifyOnly = true, existing?: string) => work({ type: "sandbox.dns_check", id: "dns-probe", operation_id: "dns-op", provider: "opensandbox",
    generation: 1, requirement, verify_only: verifyOnly, expires_at: Date.now() + 120_000, sandbox_id: existing });

  it("verifies through the guest resolver and deletes the temporary sandbox before reporting success", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 })); vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("dns-sandbox"); vi.mocked(connection.exec).mockResolvedValue("10.20.1.1 STREAM dns-health.corp.example\n10.20.1.1 DGRAM\n");
    const client: OpenSandboxClient = { create: vi.fn(async () => connection), connect: vi.fn(), destroy: vi.fn() };
    const handle = await createRunner(client, requirement).open({ work: dnsWork(), workerId: "worker-a", signal: new AbortController().signal });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);
    expect(connection.exec).toHaveBeenCalledWith("LC_ALL=C getent ahostsv4 'dns-health.corp.example'", expect.objectContaining({ timeoutMs: expect.any(Number) }));
    expect(connection.destroy).toHaveBeenCalled();
    expect(vi.mocked(connection.destroy).mock.invocationCallOrder[0]).toBeLessThan(reportFetch.mock.invocationCallOrder[0]);
    expect(requestBodies(reportFetch)).toContainEqual(expect.objectContaining({ ok: true, result: expect.stringContaining('"cleaned_up":true') }));
  });

  it("refuses a mismatched declaration before creating a sandbox", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 202 })));
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(), destroy: vi.fn() };
    const handle = await createRunner(client, { ...requirement, profile_id: "standby" }).open({ work: dnsWork(), workerId: "worker-a", signal: new AbortController().signal });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await expect(handle.runInput(input!, new AbortController().signal)).rejects.toThrow("declaration_mismatch");
    expect(client.create).not.toHaveBeenCalled();
  });

  it("keeps an attached sandbox on failed recheck but removes a new sandbox on failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 202 })));
    const connection = sandbox("existing"); vi.mocked(connection.exec).mockResolvedValue("8.8.8.8 STREAM dns-health.corp.example");
    const client: OpenSandboxClient = { create: vi.fn(async () => connection), connect: vi.fn(async () => connection), destroy: vi.fn() };
    for (const existing of ["existing", undefined]) {
      vi.mocked(connection.destroy).mockClear();
      const handle = await createRunner(client, requirement).open({ work: dnsWork(false, existing), workerId: "worker-a", signal: new AbortController().signal });
      const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
      await expect(handle.runInput(input!, new AbortController().signal)).rejects.toThrow("unexpected addresses");
      expect(connection.destroy).toHaveBeenCalledTimes(existing ? 0 : 1);
    }
  });
  it("deduplicates directories and passes twenty files to one SDK call", async () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ path: `/sandbox/.skills/demo/${i % 2 ? "scripts/" : ""}file-${i}`, bytes: new Uint8Array([0, 255, i]) }));
    const sdk = { files: { createDirectories: vi.fn(async () => {}), writeFiles: vi.fn(async () => {}) } };
    await writeOpenSandboxFiles(sdk as never, files);
    expect(sdk.files.createDirectories).toHaveBeenCalledExactlyOnceWith([
      { path: "/sandbox/.skills/demo", mode: 755 }, { path: "/sandbox/.skills/demo/scripts", mode: 755 },
    ]);
    expect(sdk.files.writeFiles).toHaveBeenCalledExactlyOnceWith(files.map((file) => ({ path: file.path, data: file.bytes })));
  });

  it("connects once for a batch and acknowledges binary and empty files together", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn() };
    const handle = await createRunner(client).open({ work: batchWork(), workerId: "worker-a", signal: new AbortController().signal });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);
    expect(client.connect).toHaveBeenCalledExactlyOnceWith("osbx_123");
    expect(connection.writeFiles).toHaveBeenCalledExactlyOnceWith([
      { path: "/sandbox/a.bin", bytes: Uint8Array.from([0, 255, 1]) }, { path: "/sandbox/empty", bytes: new Uint8Array() },
    ]);
    expect(connection.writeFile).not.toHaveBeenCalled();
    expect(connection.close).toHaveBeenCalledOnce();
    expect(requestBodies(reportFetch)).toContainEqual(expect.objectContaining({ ok: true, result: JSON.stringify({ written_paths: ["/sandbox/a.bin", "/sandbox/empty"] }) }));
  });

  it("reports a failed batch and closes the connection without reporting success", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    vi.mocked(connection.writeFiles).mockRejectedValueOnce(new Error("second upload failed"));
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn() };
    const handle = await createRunner(client).open({ work: batchWork(), workerId: "worker-a", signal: new AbortController().signal });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await expect(handle.runInput(input!, new AbortController().signal)).rejects.toThrow("second upload failed");
    expect(connection.close).toHaveBeenCalledOnce();
    expect(requestBodies(reportFetch)).toEqual([expect.objectContaining({ ok: false, error: "second upload failed" })]);
  });

  it("interrupts the exact OpenSandbox command after an OMA interrupt", async () => {
    let complete!: (result: { logs: { stdout: Array<{ text: string }>; stderr: Array<{ text: string }> }; exitCode: number }) => void;
    const running = new Promise<{ logs: { stdout: Array<{ text: string }>; stderr: Array<{ text: string }> }; exitCode: number }>((resolve) => {
      complete = resolve;
    });
    const commands = {
      run: vi.fn(async (_command: string, _options: unknown, handlers?: { onInit?: (input: { id: string }) => void | Promise<void> }) => {
        await handlers?.onInit?.({ id: "command-123" });
        return running;
      }),
      interrupt: vi.fn(async () => {
        complete({ logs: { stdout: [], stderr: [] }, exitCode: 143 });
      }),
    };
    const controller = new AbortController();
    const pending = runOpenSandboxCommand(commands, "sleep 60", {
      workingDirectory: "/sandbox",
      signal: controller.signal,
    });

    controller.abort("user.interrupt");

    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(commands.interrupt).toHaveBeenCalledWith("command-123");
  });

  it("waits for a Creating sandbox to accept a connection", async () => {
    const connect = vi.fn()
      .mockRejectedValueOnce(new Error("sandbox is still creating"))
      .mockRejectedValueOnce(new Error("sandbox is still creating"))
      .mockResolvedValue(sandbox("osbx_123"));

    await expect(waitForOpenSandboxConnection(connect, { attempts: 3, delayMs: 0 }))
      .resolves.toMatchObject({ sandboxId: "osbx_123" });
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it("creates its working directory with OpenSandbox's octal-digit permission format", async () => {
    const createDirectories = vi.fn(async () => {});
    await ensureWorkingDirectory(
      { files: { createDirectories } } as never,
      "/sandbox",
    );

    expect(createDirectories).toHaveBeenCalledWith([
      { path: "/sandbox", mode: 755 },
    ]);
  });

  it("creates a file's parent directory before materializing it", async () => {
    const createDirectories = vi.fn(async () => {});
    await ensureFileParentDirectory(
      { files: { createDirectories } } as never,
      "/sandbox/session/uploads/report.txt",
    );

    expect(createDirectories).toHaveBeenCalledWith([
      { path: "/sandbox/session/uploads", mode: 755 },
    ]);
  });

  it("creates through the SDK client and returns the durable OpenSandbox id", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    const client: OpenSandboxClient = {
      create: vi.fn(async () => connection),
      connect: vi.fn(),
      destroy: vi.fn(),
    };
    const runner = createRunner(client);
    const handle = await runner.open({
      work: createWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(client.create).toHaveBeenCalledWith({
      sessionId: "session-1", environmentId: "env-1", generation: 2,
    });
    expect(connection.close).toHaveBeenCalledOnce();
    const bodies = requestBodies(reportFetch);
    expect(bodies).toContainEqual(expect.objectContaining({
      sandbox_id: "osbx_123", sandbox_name: "oma-session-1-g2", provider: "opensandbox", status: "running",
    }));
    expect(bodies).toContainEqual(expect.objectContaining({
      ok: true,
      result: JSON.stringify({ sandbox_id: "osbx_123", sandbox_name: "oma-session-1-g2", provider: "opensandbox", generation: 2 }),
    }));
  });

  it("attaches by durable id and sends file bytes through the native file API", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    const client: OpenSandboxClient = {
      create: vi.fn(),
      connect: vi.fn(async () => connection),
      destroy: vi.fn(),
    };
    const runner = createRunner(client);
    const handle = await runner.open({
      work: writeWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(client.connect).toHaveBeenCalledWith("osbx_123");
    expect(connection.writeFile).toHaveBeenCalledWith("/sandbox/input.bin", Uint8Array.from([0, 255, 1]));
    expect(connection.close).toHaveBeenCalledOnce();
  });

  it("destroys the connected sandbox and reports it exited", async () => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    const client: OpenSandboxClient = {
      create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn(async () => {}),
    };
    const runner = createRunner(client);
    const handle = await runner.open({
      work: destroyWork(), workerId: "worker-a", signal: new AbortController().signal,
    });
    const input = await handle.nextInput({ signal: new AbortController().signal, waitMs: 0 });
    await handle.runInput(input!, new AbortController().signal);

    expect(client.destroy).toHaveBeenCalledWith("osbx_123");
    const bodies = requestBodies(reportFetch);
    expect(bodies).toContainEqual(expect.objectContaining({
      sandbox_id: "osbx_123", sandbox_name: "oma-session-1-g2", status: "exited",
    }));
  });

  it.each([false, true])( "processes batched branch files and reports worker failures (failure=%s)", async (failWrite) => {
    const reportFetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", reportFetch);
    const connection = sandbox("osbx_123");
    if (failWrite) vi.mocked(connection.writeFiles).mockRejectedValue(new Error("provider write failed"));
    const client: OpenSandboxClient = { create: vi.fn(), connect: vi.fn(async () => connection), destroy: vi.fn() };
    const handle = await createRunner(client).open({ work: batchWork(), workerId: "worker-a", signal: new AbortController().signal });
    const signal = new AbortController().signal;
    const input = (await handle.nextInput({ signal, waitMs: 0 }))!;
    if (failWrite) await expect(handle.runInput(input, signal)).rejects.toThrow("provider write failed");
    else await handle.runInput(input, signal);

    expect(connection.writeFiles).toHaveBeenCalledWith([
      { path: "/sandbox/a.bin", bytes: Uint8Array.from([0, 255, 1]) },
      { path: "/sandbox/empty", bytes: new Uint8Array() },
    ]);
    const report = requestBodies(reportFetch).at(-1) as { ok: boolean; error?: string };
    expect(report.ok).toBe(!failWrite);
    if (failWrite) expect(report.error).toContain("provider write failed");
  });
});

function createRunner(client: OpenSandboxClient, dnsDeclaration?: SandboxDnsIdentity): OpenSandboxSessionRunner {
  return new OpenSandboxSessionRunner({
    client,
    controlPlaneUrl: "https://oma.internal",
    environmentKey: "env-key",
    workerName: "worker-a",
    image: "oma-worker:latest",
    dnsDeclaration,
  });
}

function sandbox(sandboxId: string): OpenSandboxConnection {
  return {
    sandboxId,
    sandboxName: "oma-session-1-g2",
    exec: vi.fn(async () => ""),
    readFile: vi.fn(async () => ""),
    writeFile: vi.fn(async () => {}),
    writeFiles: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

function createWork(): PolledEnvironmentWork {
  return work({ type: "sandbox.create", id: "session-1", operation_id: "op-1", provider: "opensandbox", generation: 2 });
}

function writeWork(): PolledEnvironmentWork {
  return work({
    type: "sandbox.write_file", id: "session-1", operation_id: "op-2", sandbox_id: "osbx_123",
    provider: "opensandbox", generation: 2, path: "/sandbox/input.bin", content_base64: "AP8B",
  });
}

function batchWork(): PolledEnvironmentWork {
  return work({
    type: "sandbox.write_files", id: "session-1", operation_id: "op-batch", sandbox_id: "osbx_123",
    provider: "opensandbox", generation: 2,
    files: [{ path: "/sandbox/a.bin", content_base64: "AP8B" }, { path: "/sandbox/empty", content_base64: "" }],
  });
}

function destroyWork(): PolledEnvironmentWork {
  return work({ type: "sandbox.destroy", id: "session-1", operation_id: "op-3", sandbox_id: "osbx_123", provider: "opensandbox", generation: 2 });
}

function work(data: PolledEnvironmentWork["data"]): PolledEnvironmentWork {
  return {
    type: "work", id: "work-1", lease_epoch: 1, environment_id: "env-1", data,
    state: "active", metadata: {}, secret: "work-secret", created_at: new Date().toISOString(),
    acknowledged_at: null, started_at: null, latest_heartbeat_at: null, stop_requested_at: null, stopped_at: null,
  };
}

function requestBodies(fetchMock: ReturnType<typeof vi.fn>): unknown[] {
  return (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).map(
    ([, init]) => JSON.parse(String(init.body)),
  );
}
