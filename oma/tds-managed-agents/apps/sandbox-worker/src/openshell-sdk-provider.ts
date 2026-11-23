import { readFileSync } from "node:fs";
import {
  errorCode,
  SandboxClient,
  type ConnectOptions,
  type ExecOptions,
  type SandboxRef,
  type SandboxSpec,
} from "@nvidia/openshell-sdk";
import type {
  ManagedSandboxConnection,
  ManagedSandboxHandle,
  ManagedSandboxProvider,
  ManagedSandboxScope,
  SandboxExecutor,
} from "@open-managed-agents/sandbox";

export interface OpenShellSdkClient {
  create(spec: SandboxSpec): Promise<SandboxRef>;
  get(name: string): Promise<SandboxRef>;
  delete(name: string): Promise<boolean>;
  waitReady(name: string, timeoutSecs: number, options?: { signal?: AbortSignal } | null): Promise<SandboxRef>;
  waitDeleted(name: string, timeoutSecs: number, options?: { signal?: AbortSignal } | null): Promise<void>;
  exec(name: string, command: string[], options?: ExecOptions | null): Promise<{
    exitCode: number;
    stdout: Buffer;
    stderr: Buffer;
  }>;
}

export interface OpenShellSdkManagedSandboxProviderOptions {
  client: () => Promise<OpenShellSdkClient>;
  image: string;
  homeDir: string;
  workdir: string;
  readyTimeoutSeconds: number;
  policy?: SandboxSpec["policy"];
}

/**
 * OpenShell gateway provider implemented entirely through NVIDIA's TypeScript
 * SDK. It intentionally lives in the Node worker, keeping the shared sandbox
 * package free of the gateway RPC dependency and preserving the CLI backend.
 */
export class OpenShellSdkManagedSandboxProvider implements ManagedSandboxProvider {
  readonly name = "openshell";
  readonly capabilities = {
    isolation: "container" as const,
    durableAttach: true,
    durableCheckpoint: false,
    networkPolicy: true,
  };

  private clientPromise: Promise<OpenShellSdkClient> | undefined;

  constructor(private readonly options: OpenShellSdkManagedSandboxProviderOptions) {}

  async create(input: ManagedSandboxScope & { generation: number }): Promise<ManagedSandboxConnection> {
    const name = managedSandboxName(input.sessionId, input.generation);
    const client = await this.client();
    try {
      await client.get(name);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      try {
        await client.create({
          name,
          image: this.options.image,
          command: ["sh", "-c", "sleep infinity"],
          labels: {
            "oma.environment_id": input.environmentId,
            "oma.session_id": input.sessionId,
          },
          ...(this.options.policy ? { policy: this.options.policy } : {}),
        });
      } catch (createError) {
        if (!isAlreadyExists(createError)) throw createError;
      }
    }
    await client.waitReady(name, this.options.readyTimeoutSeconds, undefined);
    const connection = this.connection(name, input.generation);
    await connection.executor.execChecked!("mkdir -p " + shellEscape(this.options.workdir));
    return connection;
  }

  async attach(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<ManagedSandboxConnection> {
    const client = await this.client();
    await client.get(input.handle.sandbox_id);
    await client.waitReady(input.handle.sandbox_id, this.options.readyTimeoutSeconds, undefined);
    return this.connection(input.handle.sandbox_id, input.handle.generation);
  }

  async health(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<{
    status: "healthy" | "unhealthy" | "missing";
    reason?: string;
  }> {
    try {
      const sandbox = await (await this.client()).get(input.handle.sandbox_id);
      return sandbox.phase === "ready"
        ? { status: "healthy" }
        : { status: "unhealthy", reason: `OpenShell sandbox phase is ${sandbox.phase}` };
    } catch (error) {
      if (isNotFound(error)) return { status: "missing" };
      return { status: "unhealthy", reason: errorMessage(error) };
    }
  }

  async checkpoint(): Promise<null> {
    return null;
  }

  async restore(input: ManagedSandboxScope & { generation: number }): Promise<ManagedSandboxConnection> {
    return this.create(input);
  }

  async destroy(input: ManagedSandboxScope & { handle: ManagedSandboxHandle }): Promise<void> {
    const client = await this.client();
    try {
      const deleted = await client.delete(input.handle.sandbox_id);
      if (deleted) {
        await client.waitDeleted(input.handle.sandbox_id, this.options.readyTimeoutSeconds, undefined);
      }
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  private async client(): Promise<OpenShellSdkClient> {
    this.clientPromise ??= this.options.client();
    return this.clientPromise;
  }

  private connection(name: string, generation: number): ManagedSandboxConnection {
    return {
      handle: {
        provider: this.name,
        sandbox_id: name,
        generation,
        metadata: { openshell_backend: "sdk" },
      },
      executor: new OpenShellSdkExecutor({
        client: () => this.client(),
        name,
        generation,
        homeDir: this.options.homeDir,
        workdir: this.options.workdir,
      }),
    };
  }
}

class OpenShellSdkExecutor implements SandboxExecutor {
  private readonly envVars: Record<string, string> = {};

  constructor(private readonly options: {
    client: () => Promise<OpenShellSdkClient>;
    name: string;
    generation: number;
    homeDir: string;
    workdir: string;
  }) {}

  getHomeDir(): string {
    return this.options.homeDir;
  }

  getExecutionContext() {
    return {
      type: "sandbox" as const,
      provider: "openshell",
      sandbox_id: this.options.name,
      sandbox_name: this.options.name,
      generation: this.options.generation,
    };
  }

  async exec(command: string, timeout?: number): Promise<string> {
    const result = await this.run(command, { timeoutMs: timeout });
    return combinedOutput(result.stdout, result.stderr);
  }

  async execChecked(command: string, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string> {
    const result = await this.run(command, options);
    if (result.exitCode !== 0) {
      throw new Error(
        `OpenShell SDK command failed (exit ${result.exitCode}): ${result.stderr.toString("utf8").slice(0, 1000)}`,
      );
    }
    return result.stdout.toString("utf8");
  }

  async setEnvVars(envVars: Record<string, string>): Promise<void> {
    Object.assign(this.envVars, envVars);
  }

  async readFile(path: string): Promise<string> {
    return this.execChecked(`cat ${shellEscape(this.resolvePath(path))}`);
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    const encoded = await this.execChecked(`base64 < ${shellEscape(this.resolvePath(path))}`);
    return new Uint8Array(Buffer.from(encoded.replace(/\s/g, ""), "base64"));
  }

  async writeFile(path: string, content: string): Promise<string> {
    return this.writeFileBytes(path, new TextEncoder().encode(content));
  }

  async writeFileBytes(path: string, bytes: Uint8Array): Promise<string> {
    const resolved = this.resolvePath(path);
    const result = await (await this.options.client()).exec(
      this.options.name,
      ["sh", "-c", `mkdir -p "$(dirname ${shellEscape(resolved)})" && base64 -d > ${shellEscape(resolved)}`],
      { stdin: Buffer.from(Buffer.from(bytes).toString("base64"), "utf8"), timeoutSecs: 120 },
    );
    if (result.exitCode !== 0) {
      throw new Error(`OpenShell SDK file write failed (exit ${result.exitCode}): ${result.stderr.toString("utf8").slice(0, 1000)}`);
    }
    return resolved;
  }

  private async run(command: string, options: { timeoutMs?: number; signal?: AbortSignal }): Promise<{
    exitCode: number;
    stdout: Buffer;
    stderr: Buffer;
  }> {
    const exports = Object.entries(this.envVars)
      .map(([key, value]) => `export ${key}=${shellEscape(value)}`)
      .join("; ");
    const script = `${exports ? `${exports}; ` : ""}cd ${shellEscape(this.options.workdir)} 2>/dev/null; ${command}`;
    return (await this.options.client()).exec(this.options.name, ["sh", "-c", script], {
      timeoutSecs: Math.max(1, Math.ceil((options.timeoutMs ?? 120_000) / 1_000)),
      signal: options.signal,
    });
  }

  private resolvePath(path: string): string {
    if (path.startsWith("/workspace")) return this.options.workdir + path.slice("/workspace".length);
    if (path.startsWith("/")) return path;
    return `${this.options.workdir}/${path}`;
  }
}

export function createOpenShellSdkManagedSandboxProvider(
  env: NodeJS.ProcessEnv,
): OpenShellSdkManagedSandboxProvider {
  const gateway = requiredEnv(env, "OPENSHELL_GATEWAY_URL");
  const clientCert = readOptionalPem(env.OPENSHELL_SDK_CLIENT_CERT_FILE);
  const clientKey = readOptionalPem(env.OPENSHELL_SDK_CLIENT_KEY_FILE);
  if (Boolean(clientCert) !== Boolean(clientKey)) {
    throw new Error("OPENSHELL_SDK_CLIENT_CERT_FILE and OPENSHELL_SDK_CLIENT_KEY_FILE must be set together");
  }
  const oidcToken = optional(env.OPENSHELL_OIDC_TOKEN);
  const edgeToken = optional(env.OPENSHELL_EDGE_TOKEN);
  if (oidcToken && edgeToken) throw new Error("OPENSHELL_OIDC_TOKEN and OPENSHELL_EDGE_TOKEN are mutually exclusive");
  const homeDir = optional(env.OPENSHELL_HOME_DIR) ?? "/sandbox";
  const workdir = optional(env.OPENSHELL_WORKDIR) ?? homeDir;
  if (optional(env.OPENSHELL_POLICY) && !optional(env.OPENSHELL_SDK_POLICY_JSON)) {
    throw new Error(
      "OPENSHELL_POLICY is a CLI policy file and cannot be silently ignored in SDK mode; set OPENSHELL_SDK_POLICY_JSON instead",
    );
  }
  const connectOptions: ConnectOptions = {
    gateway,
    caCert: readOptionalPem(env.OPENSHELL_SDK_CA_CERT_FILE),
    clientCert,
    clientKey,
    oidcToken,
    edgeToken,
  };
  return new OpenShellSdkManagedSandboxProvider({
    client: () => SandboxClient.connect(connectOptions),
    image: optional(env.OPENSHELL_IMAGE) ?? "ubuntu:22.04",
    homeDir,
    workdir,
    readyTimeoutSeconds: positiveInteger(env.OPENSHELL_SDK_READY_TIMEOUT_SECONDS, 30),
    policy: parsePolicyJson(env.OPENSHELL_SDK_POLICY_JSON),
  });
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = optional(env[name]);
  if (!value) throw new Error(`${name} is required when OMA_OPENSHELL_BACKEND=sdk`);
  return value;
}

function readOptionalPem(path: string | undefined): Buffer | undefined {
  const value = optional(path);
  return value ? readFileSync(value) : undefined;
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!optional(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error("OPENSHELL_SDK_READY_TIMEOUT_SECONDS must be a positive integer");
  return parsed;
}

function parsePolicyJson(value: string | undefined): SandboxSpec["policy"] | undefined {
  const source = optional(value);
  if (!source) return undefined;
  try {
    const parsed: unknown = JSON.parse(source);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("must be a JSON object");
    }
    return parsed as SandboxSpec["policy"];
  } catch (error) {
    throw new Error(
      `OPENSHELL_SDK_POLICY_JSON must be a JSON object: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function isNotFound(error: unknown): boolean {
  return errorCode(error) === "not_found";
}

function isAlreadyExists(error: unknown): boolean {
  return errorCode(error) === "already_exists";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function combinedOutput(stdout: Buffer, stderr: Buffer): string {
  return stdout.toString("utf8") + (stderr.length ? `\n${stderr.toString("utf8")}` : "");
}

function managedSandboxName(sessionId: string, generation: number): string {
  const safe = sessionId.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  return `oma-${safe || "session"}-g${generation}`;
}

function shellEscape(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
