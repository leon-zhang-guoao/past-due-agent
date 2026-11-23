import {
  ConnectionConfig,
  Sandbox,
  SandboxApiException,
  SandboxManager,
  type SandboxCreateOptions,
} from "@alibaba-group/opensandbox";
import type {
  EnvironmentWorkData,
  PolledEnvironmentWork,
  SessionExecutionHandle,
  SessionExecutionRunner,
} from "@open-managed-agents/execution-plane";
import { validateSandboxWriteFiles } from "@open-managed-agents/execution-plane";
import { dnsRequirementFromMetadata, type SandboxDnsIdentity, type SandboxDnsRequirement } from "@open-managed-agents/execution-plane";
import { assertWorkerDns, checkSandboxDns } from "./sandbox-dns.js";
import { createHash } from "node:crypto";
import { dirname } from "node:path";
import { collectSandboxOutput } from "./collect-output.js";

export interface OpenSandboxConnection {
  readonly sandboxId: string;
  /** OMA display name. Never use this in place of the provider-generated id. */
  readonly sandboxName: string;
  exec(command: string, options: { timeoutMs?: number; signal?: AbortSignal }): Promise<string>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  writeFiles(files: readonly { path: string; bytes: Uint8Array }[]): Promise<void>;
  destroy(): Promise<void>;
  close(): Promise<void>;
}

type OpenSandboxCommands = {
  run(
    command: string,
    options: { workingDirectory?: string; timeoutSeconds?: number },
    handlers?: { onInit?: (input: { id: string }) => void | Promise<void> },
  ): Promise<{
    logs: { stdout: ReadonlyArray<{ text: string }>; stderr: ReadonlyArray<{ text: string }> };
    exitCode?: number | null;
  }>;
  interrupt(commandId: string): Promise<void>;
};

export interface OpenSandboxClient {
  create(input: {
    sessionId: string;
    environmentId: string;
    generation: number;
    dnsRequirement?: SandboxDnsRequirement;
    verifyOnly?: boolean;
  }): Promise<OpenSandboxConnection>;
  connect(sandboxId: string, dnsRequirement?: SandboxDnsRequirement): Promise<OpenSandboxConnection>;
  destroy(sandboxId: string): Promise<void>;
}

export interface OpenSandboxClientOptions {
  url: string;
  apiKey: string;
  image: string;
  homeDir: string;
  useServerProxy: boolean;
  requestTimeoutSeconds: number;
}

const OPENSANDBOX_READY_ATTEMPTS = 8;
const OPENSANDBOX_READY_DELAY_MS = 1_000;
const OPENSANDBOX_DNS_REQUIREMENT_METADATA_KEY = "oma.dns.requirement-hash";

/**
 * OpenSandbox metadata values follow Kubernetes label-value constraints
 * (63 characters and a restricted character set). Store a compact binding
 * fingerprint there instead of the full DNS requirement JSON.
 */
function dnsRequirementFingerprint(requirement: SandboxDnsRequirement): string {
  const canonical = JSON.stringify({
    deployment_id: requirement.deployment_id,
    profile_id: requirement.profile_id,
    revision: requirement.revision,
    checks: requirement.checks.map((check) => ({
      hostname: check.hostname,
      expected_cidrs: check.expected_cidrs,
    })),
  });
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

/**
 * A newly-created OpenSandbox can be listed as `Creating` before its
 * connection and filesystem endpoints accept requests. Waiting here makes a
 * new Session's first turn behave like the later retry that would otherwise
 * reuse the now-ready sandbox.
 */
export async function waitForOpenSandboxConnection<T>(
  connect: () => Promise<T>,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? OPENSANDBOX_READY_ATTEMPTS);
  const delayMs = Math.max(0, options.delayMs ?? OPENSANDBOX_READY_DELAY_MS);
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await connect();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`OpenSandbox did not become ready after ${attempts} attempts: ${detail}`);
}

/**
 * Thin OMA-specific facade over the official OpenSandbox SDK.
 *
 * The SDK owns lifecycle + execd communication. This facade deliberately owns
 * neither a local sandbox cache nor worker state, so any worker can reconnect
 * to an existing OpenSandbox instance by id after a process replacement.
 */
export class OpenSandboxSdkClient implements OpenSandboxClient {
  constructor(private readonly options: OpenSandboxClientOptions) {}

  private newConnectionConfig(): ConnectionConfig {
    return new ConnectionConfig({
      domain: this.options.url,
      apiKey: this.options.apiKey,
      requestTimeoutSeconds: this.options.requestTimeoutSeconds,
      useServerProxy: this.options.useServerProxy,
      disableMetrics: true,
    });
  }

  async create(input: {
    sessionId: string;
    environmentId: string;
    generation: number;
    dnsRequirement?: SandboxDnsRequirement;
    verifyOnly?: boolean;
  }): Promise<OpenSandboxConnection> {
    const sandboxName = managedSandboxName(input.sessionId, input.generation);
    const metadata = {
      "oma.session_id": input.sessionId,
      "oma.environment_id": input.environmentId,
      "oma.generation": String(input.generation),
      "oma.sandbox_name": sandboxName,
      ...(input.dnsRequirement
        ? { [OPENSANDBOX_DNS_REQUIREMENT_METADATA_KEY]: dnsRequirementFingerprint(input.dnsRequirement) }
        : {}),
    };
    const existing = await this.findReusableSandbox(metadata);
    if (existing) {
      const connect = () => this.connect(existing.id, input.dnsRequirement, sandboxName);
      return existing.state === "Creating"
        ? waitForOpenSandboxConnection(connect)
        : connect();
    }

    const options: SandboxCreateOptions = {
      connectionConfig: this.newConnectionConfig(),
      image: this.options.image,
      // OMA, not OpenSandbox's TTL, owns idle/delete lifecycle. This also
      // avoids a server-side timeout silently breaking a durable OMA handle.
      timeoutSeconds: input.verifyOnly ? 120 : null,
      metadata,
    };
    const sandbox = await Sandbox.create(options);
    await waitForOpenSandboxConnection(
      () => ensureWorkingDirectory(sandbox, this.options.homeDir),
    );
    return toConnection(sandbox, this.options.homeDir, sandboxName);
  }

  async connect(sandboxId: string, dnsRequirement?: SandboxDnsRequirement, sandboxName = sandboxId): Promise<OpenSandboxConnection> {
    const sandbox = await Sandbox.connect({
      connectionConfig: this.newConnectionConfig(),
      sandboxId,
    });
    if (dnsRequirement) {
      try {
        const info = await sandbox.getInfo();
        if (info.metadata?.[OPENSANDBOX_DNS_REQUIREMENT_METADATA_KEY] !== dnsRequirementFingerprint(dnsRequirement)) {
          throw new Error("sandbox_dns_binding_mismatch: sandbox was created with another DNS requirement");
        }
      } catch (error) { await sandbox.close(); throw error; }
    }
    await ensureWorkingDirectory(sandbox, this.options.homeDir);
    return toConnection(sandbox, this.options.homeDir, sandboxName);
  }

  async destroy(sandboxId: string): Promise<void> {
    const manager = SandboxManager.create({ connectionConfig: this.newConnectionConfig() });
    try {
      await manager.killSandbox(sandboxId);
    } catch (error) {
      // Destroy work is at-least-once. A prior lease may have completed the
      // kill before crashing, so a missing lifecycle record is success.
      if (!isMissingSandboxError(error)) throw error;
    } finally {
      await manager.close();
    }
  }

  /**
   * A create work item can be leased again after its sandbox was created but
   * before its result was recorded. Metadata gives that retry a durable lookup
   * key, so it reconnects rather than leaking another container.
   */
  private async findReusableSandbox(metadata: Record<string, string>): Promise<{
    id: string;
    state: "Creating" | "Running" | "Resuming";
  } | null> {
    const manager = SandboxManager.create({ connectionConfig: this.newConnectionConfig() });
    try {
      const result = await manager.listSandboxInfos({ metadata, pageSize: 10 });
      const sandbox = result.items.find((candidate) =>
        candidate.status.state === "Creating" ||
        candidate.status.state === "Running" ||
        candidate.status.state === "Resuming",
      );
      const state = sandbox?.status.state;
      return sandbox && (state === "Creating" || state === "Running" || state === "Resuming")
        ? { id: sandbox.id, state } : null;
    } finally {
      await manager.close();
    }
  }
}

/** OpenSandbox images do not promise an OMA-specific home path. */
export async function ensureWorkingDirectory(sandbox: Sandbox, path: string): Promise<void> {
  // OpenSandbox's filesystem API expects the octal digits (755), not the
  // JavaScript numeric value of an octal literal (0o755 === 493).
  await sandbox.files.createDirectories([{ path, mode: 755 }]);
}

/** OpenSandbox's writeFiles API does not create parent directories. */
export async function ensureFileParentDirectory(sandbox: Sandbox, path: string): Promise<void> {
  await sandbox.files.createDirectories([{ path: dirname(path), mode: 755 }]);
}

/** Native multi-file upload; parent directories are deduplicated per batch. */
export async function writeOpenSandboxFiles(sandbox: Sandbox, files: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
  if (!files.length) return;
  const parents = [...new Set(files.map((file) => dirname(file.path)))];
  await sandbox.files.createDirectories(parents.map((path) => ({ path, mode: 755 })));
  await sandbox.files.writeFiles(files.map((file) => ({ path: file.path, data: file.bytes })));
}

function toConnection(sandbox: Sandbox, homeDir: string, sandboxName: string): OpenSandboxConnection {
  return {
    sandboxId: sandbox.id,
    sandboxName,
    async exec(command, options) {
      return runOpenSandboxCommand(sandbox.commands, command, {
        workingDirectory: homeDir,
        timeoutSeconds: options.timeoutMs
          ? Math.max(1, Math.ceil(options.timeoutMs / 1_000))
          : undefined,
        signal: options.signal,
      });
    },
    readFile: (path) => sandbox.files.readFile(path),
    async writeFile(path, bytes) {
      await ensureFileParentDirectory(sandbox, path);
      await sandbox.files.writeFiles([{ path, data: bytes }]);
    },
    writeFiles: (files) => writeOpenSandboxFiles(sandbox, files),
    async destroy() {
      try {
        await sandbox.kill();
      } finally {
        await sandbox.close();
      }
    },
    close: () => sandbox.close(),
  };
}

/**
 * OpenSandbox's AbortSignal only stops the client-side SSE request. Once the
 * server has emitted its command id, explicitly interrupt that command too so
 * an OMA Interrupt terminates the process inside the remote sandbox.
 */
export async function runOpenSandboxCommand(
  commands: OpenSandboxCommands,
  command: string,
  options: {
    workingDirectory: string;
    timeoutSeconds?: number;
    signal?: AbortSignal;
  },
): Promise<string> {
  let commandId: string | undefined;
  let resolveInit!: (id: string) => void;
  const init = new Promise<string>((resolve) => { resolveInit = resolve; });
  const run = commands.run(
    command,
    {
      workingDirectory: options.workingDirectory,
      ...(options.timeoutSeconds !== undefined ? { timeoutSeconds: options.timeoutSeconds } : {}),
    },
    {
      onInit: ({ id }) => {
        commandId = id;
        resolveInit(id);
      },
    },
  );
  try {
    const execution = await raceWithAbort(run, options.signal);
    const stdout = joinOpenSandboxLog(execution.logs.stdout);
    const stderr = joinOpenSandboxLog(execution.logs.stderr);
    if ((execution.exitCode ?? 0) !== 0) {
      throw new Error(
        `OpenSandbox command failed (exit ${execution.exitCode}): ${stderr || stdout}`,
      );
    }
    return stdout;
  } catch (error) {
    if (!options.signal?.aborted) throw error;
    const id = commandId ?? await waitForCommandId(init);
    if (id) await commands.interrupt(id).catch(() => undefined);
    // The SDK request can still settle after this turn is released.
    void run.catch(() => undefined);
    throw abortError(options.signal);
  }
}

function waitForCommandId(init: Promise<string>): Promise<string | undefined> {
  return Promise.race([
    init,
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 500)),
  ]);
}

function raceWithAbort<T>(operation: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return operation;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError(signal));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    operation.then(
      (value) => { cleanup(); resolve(value); },
      (error) => { cleanup(); reject(error); },
    );
  });
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  return Object.assign(
    new Error(typeof reason === "string" && reason ? reason : "remote sandbox operation interrupted"),
    { name: "AbortError" },
  );
}

/**
 * OpenSandbox may deliver one stdout/stderr line per stream event without the
 * trailing newline. Preserve an explicit newline when neither adjacent event
 * contains one; otherwise retain the original stream boundary unchanged.
 */
export function joinOpenSandboxLog(entries: ReadonlyArray<{ text: string }>): string {
  return entries.reduce((output, entry) => {
    if (!output || output.endsWith("\n") || entry.text.startsWith("\n")) {
      return output + entry.text;
    }
    return `${output}\n${entry.text}`;
  }, "");
}

export interface OpenSandboxSessionRunnerOptions {
  client: OpenSandboxClient;
  controlPlaneUrl: string;
  environmentKey: string;
  workerName: string;
  image: string;
  outputRoot?: string;
  maxOutputBytes?: number;
  dnsDeclaration?: SandboxDnsIdentity;
}

/**
 * External-work-queue runner for OpenSandbox.
 *
 * This intentionally consumes the same OMA work contract as OpenShell. The
 * only provider-specific boundary is OpenSandboxClient, which uses the
 * official SDK rather than a CLI subprocess.
 */
export class OpenSandboxSessionRunner implements SessionExecutionRunner {
  constructor(private readonly options: OpenSandboxSessionRunnerOptions) {}

  async open(input: {
    work: PolledEnvironmentWork;
    workerId: string;
    signal: AbortSignal;
  }): Promise<SessionExecutionHandle> {
    switch (input.work.data.type) {
      case "sandbox.dns_check":
        return this.openDnsCheck(input as DnsCheckInput);
      case "sandbox.create":
        return this.openCreate(input as CreateInput);
      case "sandbox.exec":
      case "sandbox.read_file":
      case "sandbox.write_file":
      case "sandbox.write_files":
      case "sandbox.collect_output":
        return this.openOperation(input as OperationInput);
      case "sandbox.destroy":
        return this.openDestroy(input as DestroyInput);
      default:
        throw new Error(
          `OpenSandbox worker does not support work type ${input.work.data.type}; configure OMA_WORK_TYPES for sandbox operations only`,
        );
    }
  }

  private async openCreate(input: CreateInput): Promise<SessionExecutionHandle> {
    assertProvider(input.work.data.provider);
    return oneShot(input.work, "sandbox.create", async () => {
      try {
        const connection = await this.options.client.create({
          sessionId: input.work.data.id,
          environmentId: input.work.environment_id,
          generation: input.work.data.generation,
        });
        try {
          await reportSandbox(this.options, input.workerId, input.work.environment_id, {
            sandbox_id: connection.sandboxId,
            sandbox_name: connection.sandboxName,
            session_id: input.work.data.id,
            provider: "opensandbox",
            image: this.options.image,
            generation: input.work.data.generation,
            status: "running",
          });
          await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: true,
            result: JSON.stringify({
              sandbox_id: connection.sandboxId,
              sandbox_name: connection.sandboxName,
              provider: "opensandbox",
              generation: input.work.data.generation,
            }),
          });
        } finally {
          await connection.close();
        }
      } catch (error) {
        await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
          session_id: input.work.data.id,
          ok: false,
          error: message(error),
        }).catch(() => {});
        throw error;
      }
    });
  }

  private openDnsCheck(input: DnsCheckInput): SessionExecutionHandle {
    return oneShot(input.work, "sandbox.dns_check", async (signal) => {
      let connection: OpenSandboxConnection | undefined;
      let keepSandbox = false;
      let deleted = false;
      try {
        assertProvider(input.work.data.provider);
        assertWorkerDns(this.options.dnsDeclaration, input.work.data.requirement);
        if (Date.now() >= input.work.data.expires_at) throw new Error("sandbox_dns_check_expired");
        signal.throwIfAborted();
        if (input.work.data.verify_only && input.work.data.sandbox_id) throw new Error("Verification requires a fresh sandbox");
        connection = input.work.data.sandbox_id
          ? await this.options.client.connect(input.work.data.sandbox_id, input.work.data.requirement)
          : await this.options.client.create({ sessionId: input.work.data.id,
            environmentId: input.work.environment_id, generation: input.work.data.generation,
            dnsRequirement: input.work.data.requirement, verifyOnly: input.work.data.verify_only });
        const dns = await checkSandboxDns(connection, input.work.data.requirement, input.work.data.generation, signal);
        if (Date.now() >= input.work.data.expires_at) throw new Error("sandbox_dns_check_expired");
        if (input.work.data.verify_only) {
          await connection.destroy();
          deleted = true;
        } else {
          await reportSandbox(this.options, input.workerId, input.work.environment_id, {
            sandbox_id: connection.sandboxId, sandbox_name: connection.sandboxName,
            session_id: input.work.data.id, provider: "opensandbox", image: this.options.image,
            generation: input.work.data.generation, status: "running" });
        }
        await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
          session_id: input.work.data.id, ok: true, result: JSON.stringify({
            sandbox_id: connection.sandboxId, sandbox_name: connection.sandboxName,
            provider: "opensandbox", generation: input.work.data.generation, dns,
            verify_only: input.work.data.verify_only, cleaned_up: input.work.data.verify_only,
          }),
        });
        keepSandbox = !input.work.data.verify_only;
      } catch (error) {
        await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
          session_id: input.work.data.id, ok: false, error: message(error),
        }).catch(() => {});
        throw error;
      } finally {
        if (connection) {
          if (!keepSandbox && !deleted && !input.work.data.sandbox_id) await connection.destroy().catch(() => {});
          await connection.close();
        }
      }
    });
  }

  private async openOperation(input: OperationInput): Promise<SessionExecutionHandle> {
    assertProvider(input.work.data.provider);
    return oneShot(input.work, input.work.data.type, async (signal) => {
      let connection: OpenSandboxConnection | undefined;
      try {
        const requirement = dnsRequirementFromMetadata(input.work.metadata);
        if (requirement && input.work.data.type === "sandbox.exec") assertWorkerDns(this.options.dnsDeclaration, requirement);
        if (requirement && this.options.dnsDeclaration?.deployment_id !== requirement.deployment_id) {
          throw new Error("sandbox_dns_deployment_mismatch");
        }
        connection = requirement
          ? await this.options.client.connect(input.work.data.sandbox_id, requirement)
          : await this.options.client.connect(input.work.data.sandbox_id);
        const result = input.work.data.type === "sandbox.collect_output"
          ? await collectSandboxOutput({
              executor: { execChecked: (command, options) => connection!.exec(command, options ?? {}) },
              root: this.options.outputRoot ?? "/sandbox/outputs",
              maxBytes: this.options.maxOutputBytes ?? 32 * 1024 * 1024,
              work: input.work as PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.collect_output" }> },
              workerId: input.workerId,
              workerName: this.options.workerName,
              environmentKey: this.options.environmentKey,
              controlPlaneUrl: this.options.controlPlaneUrl,
              signal,
            })
          : await runOperation(connection, input.work.data, signal);
        await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
          session_id: input.work.data.id,
          ok: true,
          result,
        });
      } catch (error) {
        await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
          session_id: input.work.data.id,
          ok: false,
          error: message(error),
        }).catch(() => {});
        throw error;
      } finally {
        await connection?.close().catch(() => {});
      }
    });
  }

  private async openDestroy(input: DestroyInput): Promise<SessionExecutionHandle> {
    assertProvider(input.work.data.provider);
    return oneShot(input.work, "sandbox.destroy", async () => {
      try {
        await this.options.client.destroy(input.work.data.sandbox_id);
        await reportSandbox(this.options, input.workerId, input.work.environment_id, {
          sandbox_id: input.work.data.sandbox_id,
          sandbox_name: managedSandboxName(input.work.data.id, input.work.data.generation),
          session_id: input.work.data.id,
          provider: "opensandbox",
          image: this.options.image,
          generation: input.work.data.generation,
          status: "exited",
        });
        if (input.work.data.operation_id) {
          await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: true,
            result: "destroyed",
          });
        }
      } catch (error) {
        if (input.work.data.operation_id) {
          await reportResult(this.options, input.workerId, input.work.environment_id, input.work.id, {
            session_id: input.work.data.id,
            ok: false,
            error: message(error),
          }).catch(() => {});
        }
        throw error;
      }
    });
  }
}

type CreateInput = {
  work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.create" }> };
  workerId: string;
  signal: AbortSignal;
};
type OperationInput = {
  work: PolledEnvironmentWork & {
    data: Extract<EnvironmentWorkData, { type: "sandbox.exec" | "sandbox.read_file" | "sandbox.write_file" | "sandbox.write_files" | "sandbox.collect_output" }>;
  };
  workerId: string;
  signal: AbortSignal;
};
type DnsCheckInput = {
  work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.dns_check" }> };
  workerId: string;
  signal: AbortSignal;
};
type DestroyInput = {
  work: PolledEnvironmentWork & { data: Extract<EnvironmentWorkData, { type: "sandbox.destroy" }> };
  workerId: string;
  signal: AbortSignal;
};

function oneShot(
  work: PolledEnvironmentWork,
  type: string,
  run: (signal: AbortSignal) => Promise<void>,
): SessionExecutionHandle {
  let pending = true;
  return {
    nextInput: async () => {
      if (!pending) return null;
      pending = false;
      return { id: work.id, type, payload: work.data };
    },
    runInput: async (_input, signal) => run(signal),
    checkpoint: async () => {},
    close: async () => {},
  };
}

async function runOperation(
  connection: OpenSandboxConnection,
  data: Extract<EnvironmentWorkData, { type: "sandbox.exec" | "sandbox.read_file" | "sandbox.write_file" | "sandbox.write_files" }>,
  signal: AbortSignal,
): Promise<string> {
  if (data.type === "sandbox.exec") {
    return connection.exec(data.command, { timeoutMs: data.timeout_ms, signal });
  }
  if (data.type === "sandbox.read_file") return connection.readFile(data.path);
  if (data.type === "sandbox.write_files") {
    validateSandboxWriteFiles(data.files);
    const files = data.files.map((file) => ({ path: file.path, bytes: new Uint8Array(Buffer.from(file.content_base64, "base64")) }));
    const startedAt = performance.now();
    await connection.writeFiles(files);
    console.log(JSON.stringify({
      level: "info", message: "sandbox file batch written", op: "sandbox.write_files.completed",
      sandbox_id: data.sandbox_id, operation_id: data.operation_id,
      file_count: files.length, size_bytes: files.reduce((sum, file) => sum + file.bytes.byteLength, 0),
      duration_ms: Math.round(performance.now() - startedAt),
    }));
    return JSON.stringify({ written_paths: files.map((file) => file.path) });
  }
  const bytes = new Uint8Array(Buffer.from(data.content_base64, "base64"));
  await connection.writeFile(data.path, bytes);
  return data.path;
}

function assertProvider(provider: string): asserts provider is "opensandbox" {
  if (provider !== "opensandbox") {
    throw new Error(`Cannot process ${provider} sandbox work with an opensandbox worker`);
  }
}

function managedSandboxName(sessionId: string, generation: number): string {
  const safe = sessionId.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  return `oma-${safe || "session"}-g${generation}`;
}

async function reportResult(
  options: Pick<OpenSandboxSessionRunnerOptions, "controlPlaneUrl" | "environmentKey" | "workerName">,
  workerId: string,
  environmentId: string,
  workId: string,
  report: { session_id: string; ok: boolean; result?: string; error?: string },
): Promise<void> {
  const response = await fetchWithRetry(
    `${options.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/work/${encodeURIComponent(workId)}/result`,
    {
      method: "POST",
      headers: headers(options, workerId, { "content-type": "application/json" }),
      body: JSON.stringify(report),
    },
  );
  if (!response.ok) throw new Error(`Sandbox operation result report failed (${response.status}): ${await response.text()}`);
}

async function reportSandbox(
  options: Pick<OpenSandboxSessionRunnerOptions, "controlPlaneUrl" | "environmentKey" | "workerName">,
  workerId: string,
  environmentId: string,
  report: {
    sandbox_id: string; sandbox_name?: string; session_id: string; provider: string; image: string;
    generation: number; status: "running" | "exited" | "failed";
  },
): Promise<void> {
  const response = await fetchWithRetry(
    `${options.controlPlaneUrl.replace(/\/+$/, "")}/v1/environments/${encodeURIComponent(environmentId)}/sandboxes/report`,
    {
      method: "POST",
      headers: headers(options, workerId, { "content-type": "application/json" }),
      body: JSON.stringify(report),
    },
  );
  if (!response.ok) throw new Error(`Sandbox report failed (${response.status}): ${await response.text()}`);
}

function headers(
  options: Pick<OpenSandboxSessionRunnerOptions, "environmentKey" | "workerName">,
  workerId: string,
  extra?: Record<string, string>,
): Headers {
  const result = new Headers(extra);
  result.set("x-api-key", options.environmentKey);
  result.set("anthropic-worker-id", workerId);
  result.set("oma-worker-name", options.workerName);
  result.set("anthropic-version", "2023-06-01");
  result.set("anthropic-beta", "managed-agents-2026-04-01");
  result.set("connection", "close");
  return result;
}

async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (!isTransientSocketError(error)) throw error;
    return fetch(url, init);
  }
}

function isTransientSocketError(error: unknown): boolean {
  if (!(error instanceof Error) || error.message !== "fetch failed") return false;
  const cause = (error as Error & { cause?: unknown }).cause;
  const code = cause instanceof Error ? (cause as Error & { code?: unknown }).code : undefined;
  return code === "UND_ERR_SOCKET" || code === "ECONNRESET" || code === "EPIPE" || code === "ETIMEDOUT";
}

function isMissingSandboxError(error: unknown): boolean {
  return error instanceof SandboxApiException && error.statusCode === 404;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
