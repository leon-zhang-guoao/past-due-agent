import { randomUUID } from "node:crypto";
import type { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import { validateSandboxWriteFiles } from "@open-managed-agents/execution-plane";
import { assertSandboxDnsReport, dnsRequirementFromMetadata, SANDBOX_DNS_METADATA_KEY, type SandboxDnsRequirement } from "@open-managed-agents/execution-plane";
import type { MemoryStoreService } from "@open-managed-agents/memory-store";
import type {
  ManagedSandboxConnection,
  ManagedSandboxCheckpoint,
  ManagedSandboxCapabilities,
  ManagedSandboxHandle,
  ManagedSandboxProvider,
  ManagedSandboxScope,
  SandboxExecutor,
  SandboxFileWrite,
} from "@open-managed-agents/sandbox";
import type {
  SandboxOperationResult,
  SqlSandboxOperationResultStore,
} from "./sandbox-operation-store.js";

export interface RemoteSandboxProviderOptions {
  provider: string;
  image: string;
  work: EnvironmentWorkService;
  results: SqlSandboxOperationResultStore;
  timeoutMs?: number;
  pollMs?: number;
  homeDir?: string;
  /** Whether this external runtime actually enforces OMA network policy. */
  networkPolicy?: boolean;
  /** Main-node owns the durable store; remote sandboxes only receive a local
   * synchronized copy and never receive blob-store credentials. */
  memoryService?: MemoryStoreService;
  logger?: { warn(message: string, context?: unknown): void };
  /** Checked per batch: only upgraded, online workers advertise this work type. */
  supportsBatchWrite?(input: ManagedSandboxScope): Promise<boolean>;
  resolveDnsRequirement?(input: ManagedSandboxScope): Promise<SandboxDnsRequirement | undefined>;
  findLiveSandbox(input: ManagedSandboxScope): Promise<{
    sandboxId: string;
    provider: string;
    generation: number;
    status: "spawning" | "running" | "exited" | "failed";
  } | null>;
  beforeDestroy?(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<void>;
}

export interface ExternalSandboxRuntimeProfile {
  provider: string;
  image: string;
  homeDir?: string;
  /** Default workspace for tools and skill materialization. */
  workDir?: string;
  networkPolicy?: boolean;
}

/**
 * Routes each session by its persisted Environment type rather than a
 * deployment-global sandbox provider. Quick Start stays local; isolated
 * environments can only use the remote execution plane when it is enabled.
 */
export class EnvironmentSandboxProvider implements ManagedSandboxProvider {
  readonly name = "environment-router";
  readonly capabilities: ManagedSandboxCapabilities;

  constructor(private readonly options: {
    executionMode: "embedded" | "external";
    local: ManagedSandboxProvider;
    remote: ManagedSandboxProvider;
    resolveEnvironmentType(input: ManagedSandboxScope): Promise<string | null>;
    allowLocalSubprocess: boolean;
  }) {
    // Controllers use this only for checkpoint recovery. Neither current
    // child provider supports durable checkpoints, so the shared value is safe.
    this.capabilities = {
      isolation: "container",
      durableAttach: true,
      durableCheckpoint: false,
      networkPolicy: false,
    };
  }

  acceptsHandle(handle: ManagedSandboxHandle): boolean {
    return handle.provider === this.options.local.name ||
      (this.options.remote.acceptsHandle?.(handle) ?? handle.provider === this.options.remote.name);
  }

  async create(input: ManagedSandboxScope & { generation: number }): Promise<ManagedSandboxConnection> {
    return (await this.providerFor(input)).create(input);
  }

  async attach(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<ManagedSandboxConnection> {
    return (await this.providerFor(input, input.handle)).attach(input);
  }

  async health(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }) {
    return (await this.providerFor(input, input.handle)).health(input);
  }

  async checkpoint(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor: SandboxExecutor;
  }): Promise<ManagedSandboxCheckpoint | null> {
    return (await this.providerFor(input, input.handle)).checkpoint(input);
  }

  async restore(input: ManagedSandboxScope & {
    checkpoint: ManagedSandboxCheckpoint;
    previousHandle: ManagedSandboxHandle;
    generation: number;
  }): Promise<ManagedSandboxConnection> {
    return (await this.providerFor(input, input.previousHandle)).restore(input);
  }

  async destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor?: SandboxExecutor;
  }): Promise<void> {
    await (await this.providerFor(input, input.handle)).destroy(input);
  }

  private async providerFor(
    input: ManagedSandboxScope,
    handle?: ManagedSandboxHandle,
  ): Promise<ManagedSandboxProvider> {
    const type = await this.options.resolveEnvironmentType(input);
    if (!type) throw new Error(`Environment ${input.environmentId} was not found`);

    if (type === "local_subprocess") {
      if (!this.options.allowLocalSubprocess) {
        throw new Error("Quick Start local subprocess execution is disabled by production policy");
      }
      if (handle && handle.provider !== this.options.local.name) {
        throw new Error(`sandbox ${handle.sandbox_id} is not owned by the Quick Start provider`);
      }
      return this.options.local;
    }

    if (this.options.executionMode !== "external") {
      throw new Error(
        `Environment ${input.environmentId} requires isolated sandbox execution; set OMA_EXECUTION_MODE=external to use it`,
      );
    }
    if (handle && !(this.options.remote.acceptsHandle?.(handle) ?? handle.provider === this.options.remote.name)) {
      throw new Error(`sandbox ${handle.sandbox_id} is not owned by the isolated sandbox provider`);
    }
    return this.options.remote;
  }
}

/**
 * Routes a session to the one runtime profile bound to its Environment.
 *
 * This is deliberately not a load balancer across providers: an Environment
 * owns exactly one provider. Multiple workers may serve that profile for HA.
 */
export class EnvironmentRemoteSandboxProvider implements ManagedSandboxProvider {
  readonly name = "environment-runtime";
  readonly capabilities = {
    isolation: "container" as const,
    durableAttach: true,
    durableCheckpoint: false,
    // Be conservative when an installation enables several providers.
    networkPolicy: false,
  };
  private readonly providers = new Map<string, RemoteSandboxProvider>();

  constructor(private readonly options: {
    allowedProviders: ReadonlySet<string>;
    resolveProfile(input: ManagedSandboxScope): Promise<ExternalSandboxRuntimeProfile>;
    createProvider(profile: ExternalSandboxRuntimeProfile): RemoteSandboxProvider;
  }) {}

  acceptsHandle(handle: ManagedSandboxHandle): boolean {
    return this.options.allowedProviders.has(handle.provider);
  }

  async create(input: ManagedSandboxScope & { generation: number }): Promise<ManagedSandboxConnection> {
    return (await this.providerFor(input)).create(input);
  }

  async attach(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<ManagedSandboxConnection> {
    return (await this.providerFor(input, input.handle)).attach(input);
  }

  async health(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }) {
    return (await this.providerFor(input, input.handle)).health(input);
  }

  async checkpoint(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor: SandboxExecutor;
  }) {
    return (await this.providerFor(input, input.handle)).checkpoint();
  }

  async restore(input: ManagedSandboxScope & {
    checkpoint: import("@open-managed-agents/sandbox").ManagedSandboxCheckpoint;
    previousHandle: ManagedSandboxHandle;
    generation: number;
  }) {
    return (await this.providerFor(input, input.previousHandle)).restore(input);
  }

  async destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor?: SandboxExecutor;
  }) {
    return (await this.providerFor(input, input.handle)).destroy(input);
  }

  private async providerFor(
    input: ManagedSandboxScope,
    handle?: ManagedSandboxHandle,
  ): Promise<RemoteSandboxProvider> {
    const profile = await this.options.resolveProfile(input);
    if (!this.options.allowedProviders.has(profile.provider)) {
      throw new Error(
        `Environment ${input.environmentId} is bound to unsupported external provider ${profile.provider}`,
      );
    }
    if (handle && handle.provider !== profile.provider) {
      throw new Error(
        `sandbox ${handle.sandbox_id} provider ${handle.provider} does not match Environment ${input.environmentId} runtime ${profile.provider}`,
      );
    }
    const key = JSON.stringify([profile.provider, profile.image, profile.homeDir ?? "", profile.networkPolicy ?? true]);
    let provider = this.providers.get(key);
    if (!provider) {
      provider = this.options.createProvider(profile);
      this.providers.set(key, provider);
    }
    return provider;
  }
}

export class RemoteSandboxProvider implements ManagedSandboxProvider {
  private readonly options: RemoteSandboxProviderOptions;
  readonly capabilities: {
    isolation: "container";
    durableAttach: true;
    durableCheckpoint: false;
    networkPolicy: boolean;
  };

  constructor(options: RemoteSandboxProviderOptions) {
    this.options = options;
    this.capabilities = {
      isolation: "container",
      durableAttach: true,
      durableCheckpoint: false,
      networkPolicy: options.networkPolicy ?? true,
    };
  }

  get name(): string {
    return this.options.provider;
  }

  async create(
    input: ManagedSandboxScope & { generation: number },
  ): Promise<ManagedSandboxConnection> {
    const operationId = operationIdFor("create");
    const dns = this.options.resolveDnsRequirement ? await this.options.resolveDnsRequirement(input) : undefined;
    const work = dns ? await this.options.work.enqueueSandboxDnsCheck({ ...input, operationId,
      generation: input.generation, requirement: dns, verifyOnly: false }) : await this.options.work.enqueueSandboxCreate({
      ...input,
      operationId,
      provider: this.name,
      generation: input.generation,
      metadata: { image: this.options.image },
    });
    const result = await this.waitForResult({ ...input, workId: work.id });
    const parsed = parseCreateResult(result);
    if (dns) {
      const response = JSON.parse(result.resultText!);
      assertSandboxDnsReport(response.dns, dns);
      if (response.dns.sandbox_id !== parsed.sandbox_id || response.dns.generation !== parsed.generation) throw new Error("Sandbox DNS result scope mismatch");
    }
    const handle: ManagedSandboxHandle = {
      provider: parsed.provider,
      sandbox_id: parsed.sandbox_id,
      generation: parsed.generation,
      metadata: parsed.sandbox_name || dns ? { ...(parsed.sandbox_name ? { sandbox_name: parsed.sandbox_name } : {}),
        ...(dns ? { [SANDBOX_DNS_METADATA_KEY]: JSON.stringify(dns) } : {}) } : undefined,
    };
    return { handle, executor: this.executor(input, handle) };
  }

  async attach(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<ManagedSandboxConnection> {
    const desired = await this.options.resolveDnsRequirement?.(input);
    const pinned = dnsRequirementFromMetadata(input.handle.metadata ?? {});
    if (desired && JSON.stringify(desired) !== JSON.stringify(pinned)) {
      throw new Error("sandbox_dns_binding_mismatch: existing sandbox has another DNS binding; create a new Session after the deployment switch");
    }
    if (pinned) {
      const work = await this.options.work.enqueueSandboxDnsCheck({ ...input, operationId: operationIdFor("dns-attach"),
        generation: input.handle.generation, sandboxId: input.handle.sandbox_id, requirement: pinned, verifyOnly: false });
      const result = await this.waitForResult({ ...input, workId: work.id });
      assertSandboxDnsReport(JSON.parse(result.resultText!).dns, pinned);
    }
    return { handle: input.handle, executor: this.executor(input, input.handle) };
  }

  async health(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<{ status: "healthy" | "unhealthy" | "missing"; reason?: string }> {
    const live = await this.options.findLiveSandbox(input);
    if (!live) return { status: "missing" };
    if (
      live.sandboxId === input.handle.sandbox_id &&
      live.provider === input.handle.provider &&
      live.generation === input.handle.generation &&
      live.status === "running"
    ) {
      return { status: "healthy" };
    }
    return { status: "missing" };
  }

  async checkpoint(): Promise<null> {
    return null;
  }

  async restore(input: ManagedSandboxScope & {
    generation: number;
  }): Promise<ManagedSandboxConnection> {
    return this.create(input);
  }

  async destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<void> {
    if (this.options.beforeDestroy) await this.options.beforeDestroy(input).catch((error) => this.options.logger?.warn("output collection before destroy failed", error));
    const operationId = operationIdFor("destroy");
    const work = await this.options.work.enqueueSandboxDestroy({
      ...input,
      sessionId: input.sessionId,
      operationId,
      sandboxId: input.handle.sandbox_id,
      provider: input.handle.provider,
      generation: input.handle.generation,
      metadata: { reason: "managed.release" },
    });
    await this.waitForResult({ ...input, workId: work.id });
  }

  private executor(scope: ManagedSandboxScope, handle: ManagedSandboxHandle): SandboxExecutor {
    return new RemoteSandboxExecutor(this.options, scope, handle);
  }

  private async waitForResult(input: ManagedSandboxScope & {
    workId: string;
  }): Promise<SandboxOperationResult> {
    return waitForSandboxOperationResult(this.options, input);
  }
}

class RemoteSandboxExecutor implements SandboxExecutor {
  readonly writeFilesBytes?: (files: readonly SandboxFileWrite[]) => Promise<void>;
  private readonly envVars: Record<string, string> = {};
  private readonly activeExecOperations = new Map<string, {
    abort: AbortController;
    workId?: string;
  }>();
  private readonly memoryMounts = new Map<string, RemoteMemoryMount>();

  constructor(
    private readonly options: RemoteSandboxProviderOptions,
    private readonly scope: ManagedSandboxScope,
    private readonly handle: ManagedSandboxHandle,
  ) {
    // OpenShell retains the existing single-file behavior during this pilot.
    if (options.provider === "opensandbox") {
      this.writeFilesBytes = async (files) => {
        if (!files.length) return;
        if (!await options.supportsBatchWrite?.(scope)) {
          for (const file of files) await this.writeFileBytes(file.path, file.bytes);
          return;
        }
        const entries = files.map((file) => ({ path: file.path, content_base64: Buffer.from(file.bytes).toString("base64") }));
        validateSandboxWriteFiles(entries);
        await this.runRemoteOperation("write-files", (operationId) => options.work.enqueueSandboxWriteFiles({
          ...scope,
          operationId,
          sandboxId: handle.sandbox_id,
          provider: handle.provider,
          generation: handle.generation,
          metadata: this.dnsMetadata(),
          files: entries,
        }));
        // Preparation writes do not execute agent code. One reconciliation
        // after a successful batch preserves memory-store visibility.
        await this.syncMemoryStores();
      };
    }
  }

  getExecutionContext(): {
    type: "sandbox";
    provider: string;
    sandbox_id: string;
    sandbox_name: string;
    generation: number;
    environment_id: string;
  } {
    return {
      type: "sandbox",
      provider: this.handle.provider,
      sandbox_id: this.handle.sandbox_id,
      sandbox_name: this.handle.metadata?.sandbox_name ?? this.handle.sandbox_id,
      generation: this.handle.generation,
      environment_id: this.scope.environmentId,
    };
  }

  getHomeDir(): string {
    return this.options.homeDir ?? "/home/user";
  }

  async exec(command: string, timeout?: number): Promise<string> {
    const text = await this.execRemote(command, timeout);
    await this.syncMemoryStores();
    return text;
  }

  private async execRemote(command: string, timeout?: number): Promise<string> {
    const result = await this.runRemoteOperation("exec", (operationId) =>
      this.options.work.enqueueSandboxExec({
        ...this.scope,
        operationId,
        sandboxId: this.handle.sandbox_id,
        provider: this.handle.provider,
        generation: this.handle.generation,
        command: this.withEnv(command),
        timeoutMs: timeout,
        metadata: this.dnsMetadata(),
      }),
      { cancellable: true, timeoutMs: timeout },
    );
    return result.resultText ?? "";
  }

  async execChecked(
    command: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    if (options.signal?.aborted) throw remoteOperationAbortError();
    const onAbort = () => { void this.interrupt(); };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await this.exec(command, options.timeoutMs);
      if (options.signal?.aborted) throw remoteOperationAbortError();
      return result;
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  async interrupt(): Promise<void> {
    await Promise.allSettled(
      [...this.activeExecOperations.values()].map(async (operation) => {
        try {
          // No worker lease is supplied here: the control plane records an
          // intent for the active work, which its current owner observes on
          // the next heartbeat. The work id is immutable across that lease.
          if (operation.workId) {
            await this.options.work.stop({
              tenantId: this.scope.tenantId,
              environmentId: this.scope.environmentId,
              workId: operation.workId,
              force: false,
            });
          }
        } finally {
          operation.abort.abort("remote sandbox operation interrupted");
        }
      }),
    );
  }

  async setEnvVars(envVars: Record<string, string>): Promise<void> {
    Object.assign(this.envVars, envVars);
  }

  async readFile(path: string): Promise<string> {
    return this.readFileRemote(path);
  }

  private async readFileRemote(path: string): Promise<string> {
    const result = await this.runRemoteOperation("read", (operationId) =>
      this.options.work.enqueueSandboxReadFile({
        ...this.scope,
        operationId,
        sandboxId: this.handle.sandbox_id,
        provider: this.handle.provider,
        generation: this.handle.generation,
        path,
        metadata: this.dnsMetadata(),
      })
    );
    return result.resultText ?? "";
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    const output = await this.execRemote(
      `(base64 -w0 ${shellEscape(path)} 2>/dev/null || base64 ${shellEscape(path)} | tr -d '\\n')`,
    );
    return Buffer.from(output.trim(), "base64");
  }

  async writeFile(path: string, content: string): Promise<string> {
    const result = await this.writeFileRemote(path, Buffer.from(content, "utf8"));
    await this.syncMemoryStores();
    return result;
  }

  private async writeFileRemote(path: string, bytes: Uint8Array): Promise<string> {
    const result = await this.runRemoteOperation("write", (operationId) =>
      this.options.work.enqueueSandboxWriteFile({
        ...this.scope,
        operationId,
        sandboxId: this.handle.sandbox_id,
        provider: this.handle.provider,
        generation: this.handle.generation,
        path,
        contentBase64: Buffer.from(bytes).toString("base64"),
        metadata: this.dnsMetadata(),
      })
    );
    return result.resultText ?? path;
  }

  async writeFileBytes(path: string, bytes: Uint8Array): Promise<string> {
    const result = await this.writeFileRemote(path, bytes);
    await this.syncMemoryStores();
    return result;
  }

  async mountMemoryStore(opts: {
    storeName: string;
    storeId: string;
    mountPath?: string;
    access?: "read_only" | "read_write";
    readOnly?: boolean;
  }): Promise<{ mountPath: string; mode: "synchronized"; readOnlyEnforced: boolean }> {
    if (!this.options.memoryService) {
      throw new Error("RemoteSandboxExecutor: memory synchronization is not configured");
    }
    const mountPath = remoteMemoryMountPath(this.getHomeDir(), opts.storeName, opts.mountPath);
    const readOnly = opts.access === "read_only" || opts.readOnly === true;
    const rows = await this.options.memoryService.listMemories({
      tenantId: this.scope.tenantId,
      storeId: opts.storeId,
    });
    const entries = new Map<string, RemoteMemoryEntry>();

    await this.execRemote(`mkdir -p ${shellEscape(mountPath)}`);
    for (const row of rows) {
      const memory = await this.options.memoryService.readById({
        tenantId: this.scope.tenantId,
        storeId: opts.storeId,
        memoryId: row.id,
      });
      if (!memory) continue;
      const target = `${mountPath}${memory.path}`;
      await this.execRemote(`mkdir -p ${shellEscape(dirnameOf(target))}`);
      await this.writeFileRemote(target, Buffer.from(memory.content ?? "", "utf8"));
      entries.set(memory.path, { memoryId: memory.id, contentSha256: memory.content_sha256 });
    }
    if (readOnly) await this.execRemote(`chmod -R a-w ${shellEscape(mountPath)}`);

    this.memoryMounts.set(opts.storeName, {
      storeId: opts.storeId,
      mountPath,
      readOnly,
      entries,
    });
    await this.setEnvVars({ [memoryEnvVar(opts.storeName)]: mountPath });
    return { mountPath, mode: "synchronized", readOnlyEnforced: readOnly };
  }

  async destroy(): Promise<void> {
    if (this.memoryMounts.size) await this.syncMemoryStores();
    if (this.options.beforeDestroy) await this.options.beforeDestroy({ ...this.scope, handle: this.handle }).catch((error) => this.options.logger?.warn("output collection before destroy failed", error));
    const work = await this.options.work.enqueueSandboxDestroy({
      ...this.scope,
      operationId: operationIdFor("destroy"),
      sandboxId: this.handle.sandbox_id,
      provider: this.handle.provider,
      generation: this.handle.generation,
      metadata: { reason: "executor.destroy" },
    });
    await waitForSandboxOperationResult(this.options, {
      ...this.scope,
      workId: work.id,
    });
  }

  private withEnv(command: string): string {
    const prefix = Object.entries(this.envVars)
      .map(([key, value]) => `export ${key}=${shellEscape(value)}`)
      .join("; ");
    return prefix ? `${prefix}; ${command}` : command;
  }

  private async runRemoteOperation(
    prefix: string,
    enqueue: (operationId: string) => Promise<{ id: string }>,
    options: { cancellable?: boolean; timeoutMs?: number } = {},
  ): Promise<SandboxOperationResult> {
    const abort = options.cancellable ? new AbortController() : undefined;
    const pendingId = operationIdFor(prefix);
    if (abort) this.activeExecOperations.set(pendingId, { abort });
    try {
      if (prefix === "exec" && this.options.resolveDnsRequirement) {
        const desired = await this.options.resolveDnsRequirement(this.scope);
        const pinned = dnsRequirementFromMetadata(this.handle.metadata ?? {});
        if (desired && JSON.stringify(desired) !== JSON.stringify(pinned)) {
          throw new Error("sandbox_dns_binding_mismatch: restart the sandbox after the enterprise DNS switch");
        }
      }
      const work = await enqueue(pendingId);
      const operation = abort
        ? this.activeExecOperations.get(pendingId)
        : undefined;
      if (operation) {
        operation.workId = work.id;
        if (abort?.signal.aborted) {
          await this.options.work.stop({
            tenantId: this.scope.tenantId,
            environmentId: this.scope.environmentId,
            workId: work.id,
            force: false,
          });
          throw remoteOperationAbortError();
        }
      }
      return await waitForSandboxOperationResult(this.options, {
        ...this.scope,
        workId: work.id,
      }, abort?.signal, options.timeoutMs);
    } finally {
      this.activeExecOperations.delete(pendingId);
    }
  }

  private dnsMetadata(): Record<string, string> {
    const raw = this.handle.metadata?.[SANDBOX_DNS_METADATA_KEY];
    return raw ? { [SANDBOX_DNS_METADATA_KEY]: raw } : {};
  }

  private async syncMemoryStores(): Promise<void> {
    if (!this.options.memoryService) return;
    for (const mount of this.memoryMounts.values()) {
      if (mount.readOnly) continue;
      const manifest = await this.readMemoryManifest(mount.mountPath);
      for (const [path, sha] of manifest) {
        const previous = mount.entries.get(path);
        if (previous?.contentSha256 === sha) continue;
        const content = await this.readFileRemote(`${mount.mountPath}${path}`);
        const actor = { type: "agent_session" as const, id: this.scope.sessionId };
        if (previous) {
          const updated = await this.options.memoryService.updateById({
            tenantId: this.scope.tenantId,
            storeId: mount.storeId,
            memoryId: previous.memoryId,
            content,
            precondition: { type: "content_sha256", content_sha256: previous.contentSha256 },
            actor,
          });
          mount.entries.set(path, { memoryId: updated.id, contentSha256: updated.content_sha256 });
        } else {
          const created = await this.options.memoryService.writeByPath({
            tenantId: this.scope.tenantId,
            storeId: mount.storeId,
            path,
            content,
            precondition: { type: "not_exists" },
            actor,
          });
          mount.entries.set(path, { memoryId: created.id, contentSha256: created.content_sha256 });
        }
      }
      for (const [path, previous] of [...mount.entries]) {
        if (manifest.has(path)) continue;
        await this.options.memoryService.deleteById({
          tenantId: this.scope.tenantId,
          storeId: mount.storeId,
          memoryId: previous.memoryId,
          expectedSha: previous.contentSha256,
          actor: { type: "agent_session", id: this.scope.sessionId },
        });
        mount.entries.delete(path);
      }
    }
  }

  private async readMemoryManifest(mountPath: string): Promise<Map<string, string>> {
    const command = `if [ -d ${shellEscape(mountPath)} ]; then find ${shellEscape(mountPath)} -type f -print0 | sort -z | xargs -0 -r sha256sum --zero | base64 -w0; fi`;
    const encoded = (await this.execRemote(command)).trim();
    const result = new Map<string, string>();
    if (!encoded) return result;
    const records = Buffer.from(encoded, "base64").toString("utf8").split("\0");
    for (const record of records) {
      if (!record) continue;
      const match = /^([a-f0-9]{64})  (.+)$/i.exec(record);
      if (!match) throw new Error("Invalid synchronized memory manifest from sandbox");
      const absolutePath = match[2]!;
      if (!absolutePath.startsWith(`${mountPath}/`)) {
        throw new Error("Synchronized memory manifest escaped its mount path");
      }
      result.set(`/${absolutePath.slice(mountPath.length + 1)}`, match[1]!.toLowerCase());
    }
    return result;
  }
}

interface RemoteMemoryEntry { memoryId: string; contentSha256: string }
interface RemoteMemoryMount {
  storeId: string;
  mountPath: string;
  readOnly: boolean;
  entries: Map<string, RemoteMemoryEntry>;
}

function remoteMemoryMountPath(workDir: string, storeName: string, requested?: string): string {
  const relative = requested?.trim() || `.oma/memory/${storeName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "store"}`;
  if (relative.startsWith("/") || relative.split("/").some((part) => part === "..")) {
    throw new Error("memory mount_path must be a relative path inside the sandbox work directory");
  }
  return `${workDir.replace(/\/+$/, "")}/${relative.replace(/^\.\//, "")}`;
}

function memoryEnvVar(storeName: string): string {
  return `OMA_MEMORY_${storeName.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

function dirnameOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : ".";
}

async function waitForSandboxOperationResult(
  options: RemoteSandboxProviderOptions,
  input: ManagedSandboxScope & { workId: string },
  signal?: AbortSignal,
  requestedTimeoutMs?: number,
): Promise<SandboxOperationResult> {
  // The worker may legitimately spend the full exec timeout running the
  // command. Give delivery a small margin before declaring the work lost.
  const timeoutMs = Math.max(1, options.timeoutMs ?? 120_000, (requestedTimeoutMs ?? options.timeoutMs ?? 120_000) + 15_000);
  const pollMs = Math.max(10, options.pollMs ?? 100);
  const deadline = Date.now() + timeoutMs;
  do {
    if (signal?.aborted) throw remoteOperationAbortError();
    const result = await options.results.get(input);
    if (result) {
      if (!result.ok) {
        throw new Error(result.errorText ?? `remote sandbox work ${input.workId} failed`);
      }
      return result;
    }
    await delayWithAbort(
      Math.min(pollMs, Math.max(1, deadline - Date.now())),
      signal,
    );
  } while (Date.now() < deadline);
  throw new Error(`remote sandbox work ${input.workId} timed out after ${timeoutMs}ms`);
}

function remoteOperationAbortError(): Error {
  return Object.assign(new Error("remote sandbox operation interrupted"), {
    name: "AbortError",
  });
}

function parseCreateResult(result: SandboxOperationResult): {
  sandbox_id: string;
  sandbox_name?: string;
  provider: string;
  generation: number;
} {
  const parsed = JSON.parse(result.resultText ?? "{}") as {
    sandbox_id?: unknown;
    sandbox_name?: unknown;
    provider?: unknown;
    generation?: unknown;
  };
  if (
    typeof parsed.sandbox_id !== "string" ||
    typeof parsed.provider !== "string" ||
    !Number.isInteger(parsed.generation)
  ) {
    throw new Error("remote sandbox create returned an invalid handle");
  }
  return {
    sandbox_id: parsed.sandbox_id,
    sandbox_name: typeof parsed.sandbox_name === "string" ? parsed.sandbox_name : undefined,
    provider: parsed.provider,
    generation: Number(parsed.generation),
  };
}

function operationIdFor(prefix: string): string {
  return `sop_${prefix}_${randomUUID().replaceAll("-", "")}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return delay(ms);
  if (signal.aborted) return Promise.reject(remoteOperationAbortError());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(remoteOperationAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function shellEscape(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
