// OpenShellSandbox — CLI-based SandboxExecutor using `openshell` commands.
//
// Per-session sandbox lifecycle:
//   1. sandboxFactory → `openshell sandbox create` (with configured gateway/image/policy)
//   2. exec() → `openshell sandbox exec <name> -- sh -c "<cmd>"`
//   3. readFile() → exec `cat <path>`
//   4. writeFile() → exec with heredoc/base64 pipe
//   5. destroy() → `openshell sandbox delete <name>`
//
// Mirrors cma-verification's spawn pattern (CLI-driven, per-session naming).
// Future: gRPC adapter can implement the same interface with lower latency.
//
// SECURITY: OpenShell provides container-level isolation. Each session gets
// its own sandbox container with the configured policy.

import { execSync, spawn, type ChildProcess } from "node:child_process";
import type { ProcessHandle, SandboxExecutor, SandboxFactory, SandboxFactoryContext, SandboxFactoryEnv } from "../ports";
import type {
  ManagedSandboxConnection,
  ManagedSandboxHandle,
  ManagedSandboxProvider,
  ManagedSandboxScope,
} from "../managed-provider";
import { getLogger } from "@open-managed-agents/observability";

const log = getLogger("openshell-sandbox");

export interface OpenShellSandboxOptions {
  /** Sandbox name (unique per session). */
  name: string;
  /** OpenShell gateway (e.g. "local", "podman://...", or a remote gRPC endpoint). */
  gateway: string;
  /** Container image to use (e.g. "ubuntu:22.04", "ant-worker:1.9.2"). */
  image: string;
  /** Policy file path for sandbox restrictions. Empty = no policy. */
  policyFile?: string;
  /** Default command timeout in ms. */
  defaultTimeoutMs?: number;
  /** Working directory inside the sandbox. */
  workdir?: string;
  /** Home directory inside the sandbox. */
  homeDir?: string;
}

export class OpenShellSandbox implements SandboxExecutor {
  private readonly name: string;
  private readonly gateway: string;
  private readonly defaultTimeoutMs: number;
  private readonly workdir: string;
  private readonly homeDir: string;
  private envVars: Record<string, string> = {};

  constructor(opts: OpenShellSandboxOptions) {
    this.name = opts.name;
    this.gateway = opts.gateway;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 120_000;
    this.homeDir = opts.homeDir ?? "/sandbox";
    this.workdir = opts.workdir ?? this.homeDir;
  }

  getHomeDir(): string {
    return this.homeDir;
  }

  async exec(command: string, timeout?: number): Promise<string> {
    const timeoutMs = timeout ?? this.defaultTimeoutMs;

    // Build env export prefix for the command
    const envPrefix = Object.entries(this.envVars)
      .map(([k, v]) => `export ${k}=${shellEscape(v)}`)
      .join("; ");

    const fullCmd = envPrefix
      ? `${envPrefix}; cd ${this.workdir} 2>/dev/null; ${command}`
      : `cd ${this.workdir} 2>/dev/null; ${command}`;

    return new Promise<string>((resolve) => {
      const args = openShellSandboxExecArgs(this.name, ["sh", "-c", fullCmd], this.gateway);

      const child = spawn("openshell", args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: process.env as Record<string, string>,
      });

      let stdout = "";
      let stderr = "";

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const killer = setTimeout(() => {
        try {
          child.kill("SIGTERM");
          setTimeout(() => {
            try { child.kill("SIGKILL"); } catch { /* gone */ }
          }, 1_000);
        } catch { /* already gone */ }
      }, timeoutMs);

      child.on("close", (code, signal) => {
        clearTimeout(killer);
        const exit = signal ? `signal=${signal}` : `exit=${code}`;
        const combined =
          (stdout + (stderr ? `\n${stderr}` : "")).replace(/\s+$/, "") +
          (code !== 0 ? `\n[exit ${exit}]` : "");
        resolve(combined);
      });

      child.on("error", (err) => {
        clearTimeout(killer);
        resolve(`[error: ${err.message}]`);
      });
    });
  }

  async execChecked(
    command: string,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<string> {
    const envPrefix = Object.entries(this.envVars)
      .map(([key, value]) => `export ${key}=${shellEscape(value)}`)
      .join("; ");
    const fullCommand = envPrefix
      ? `${envPrefix}; cd ${this.workdir} 2>/dev/null; ${command}`
      : `cd ${this.workdir} 2>/dev/null; ${command}`;
    return runCheckedOpenShellCommand({
      name: this.name,
      command: fullCommand,
      timeoutMs: options.timeoutMs ?? this.defaultTimeoutMs,
      signal: options.signal,
      gateway: this.gateway,
    });
  }

  async setEnvVars(envVars: Record<string, string>): Promise<void> {
    Object.assign(this.envVars, envVars);
  }

  async readFile(path: string): Promise<string> {
    const resolved = this.resolvePath(path);
    return this.exec(`cat ${shellEscape(resolved)}`);
  }

  async writeFile(path: string, content: string): Promise<string> {
    return this.writeFileBytes(path, new TextEncoder().encode(content));
  }

  async writeFileBytes(path: string, bytes: Uint8Array): Promise<string> {
    const resolved = this.resolvePath(path);
    const command = `mkdir -p "$(dirname ${shellEscape(resolved)})" && base64 -d > ${shellEscape(resolved)}`;
    await this.execWithStdin(command, Buffer.from(bytes).toString("base64"), this.defaultTimeoutMs);
    return resolved;
  }

  async startProcess(command: string): Promise<ProcessHandle | null> {
    // Start process in background inside sandbox
    const envPrefix = Object.entries(this.envVars)
      .map(([k, v]) => `export ${k}=${shellEscape(v)}`)
      .join("; ");
    const fullCmd = envPrefix
      ? `${envPrefix}; cd ${this.workdir} 2>/dev/null; ${command}`
      : `cd ${this.workdir} 2>/dev/null; ${command}`;

    const result = execSync(`openshell ${
      openShellSandboxExecShellArgs(
        this.name,
        ["sh", "-c", `nohup sh -c ${shellEscape(fullCmd)} > /tmp/.proc_stdout 2> /tmp/.proc_stderr & echo $!`],
        this.gateway,
      )
    }`, {
      encoding: "utf-8",
      timeout: 10_000,
    }).trim();

    const pid = parseInt(result, 10);
    if (isNaN(pid)) return null;

    const sandboxName = this.name;
    return {
      id: `${sandboxName}-${pid}`,
      pid,
      kill: async (signal: string) => {
        try {
          execSync(
            `openshell ${openShellSandboxExecShellArgs(sandboxName, ["kill", `-${signal === "SIGKILL" ? "9" : "15"}`, String(pid)], this.gateway)}`,
            { stdio: "ignore", timeout: 5_000 },
          );
        } catch { /* process might already be gone */ }
      },
      getLogs: async () => {
        try {
          const stdout = execSync(
            `openshell ${openShellSandboxExecShellArgs(sandboxName, ["cat", "/tmp/.proc_stdout"], this.gateway)} 2>/dev/null`,
            { encoding: "utf-8", timeout: 5_000 },
          );
          const stderr = execSync(
            `openshell ${openShellSandboxExecShellArgs(sandboxName, ["cat", "/tmp/.proc_stderr"], this.gateway)} 2>/dev/null`,
            { encoding: "utf-8", timeout: 5_000 },
          );
          return { stdout, stderr };
        } catch {
          return { stdout: "", stderr: "" };
        }
      },
      getStatus: async () => {
        try {
          execSync(
            `openshell ${openShellSandboxExecShellArgs(sandboxName, ["kill", "-0", String(pid)], this.gateway)}`,
            { stdio: "ignore", timeout: 5_000 },
          );
          return "running";
        } catch {
          return "exited";
        }
      },
    };
  }

  async destroy(): Promise<void> {
    try {
      execSync(`openshell ${openShellSandboxDeleteArgs(this.name, this.gateway).map(shellEscape).join(" ")}`, {
        stdio: "ignore",
        timeout: 30_000,
      });
      log.info({ sandbox: this.name }, "sandbox destroyed");
    } catch (err) {
      log.warn({ sandbox: this.name, err }, "sandbox destroy failed (may already be gone)");
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private execWithStdin(command: string, stdin: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const args = openShellSandboxExecArgs(this.name, ["sh", "-c", command], this.gateway);
      const child = spawn("openshell", args, {
        stdio: ["pipe", "pipe", "pipe"],
        env: process.env as Record<string, string>,
      });

      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;

      child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
      child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(stdout);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill("SIGTERM"); } catch { /* gone */ }
      }, timeoutMs);

      child.once("error", (error) => finish(error));
      child.once("close", (code, signal) => {
        if (timedOut) {
          finish(new Error(`OpenShell stdin command timed out after ${timeoutMs}ms`));
        } else if (code !== 0) {
          finish(new Error(
            `OpenShell stdin command failed (${signal ?? `exit ${code}`}): ${stderr.slice(0, 1000)}`,
          ));
        } else {
          finish();
        }
      });

      child.stdin?.end(stdin);
    });
  }

  private resolvePath(path: string): string {
    // Rewrite /workspace → workdir (same convention as local-subprocess)
    if (path.startsWith("/workspace")) {
      return this.workdir + path.slice("/workspace".length);
    }
    // Absolute paths pass through
    if (path.startsWith("/")) return path;
    // Relative paths resolve against workdir
    return `${this.workdir}/${path}`;
  }
}

// ── Factory ────────────────────────────────────────────────────────────────

/** Check if a sandbox already exists. */
export function sandboxExists(name: string, gateway = "local"): boolean {
  try {
    execSync(
      `openshell ${openShellSandboxGetArgs(name, gateway).map(shellEscape).join(" ")}`,
      { stdio: "ignore", timeout: 5_000 },
    );
    return true;
  } catch {
    return false;
  }
}

/** Wait for sandbox to appear in 'Ready' phase. Polls every 500ms. */
export async function waitForReady(
  name: string,
  timeoutMs: number = 30_000,
  gateway = "local",
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const out = execSync(`openshell ${openShellSandboxGetArgs(name, gateway).map(shellEscape).join(" ")}`, {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5_000,
      });
      if (out.includes("Ready") || out.includes("Running")) return;
    } catch {
      // Not ready yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Sandbox '${name}' did not reach Ready state within ${timeoutMs}ms`);
}

export const sandboxFactory: SandboxFactory = async (
  ctx: SandboxFactoryContext,
  env: SandboxFactoryEnv,
) => {
  const gateway = env.OPENSHELL_GATEWAY ?? "local";
  const image = env.OPENSHELL_IMAGE ?? "ubuntu:22.04";
  const policyFile = env.OPENSHELL_POLICY ?? "";
  const homeDir = env.OPENSHELL_HOME_DIR ?? "/sandbox";
  const workdir = env.OPENSHELL_WORKDIR ?? homeDir;
  const sandboxName = `oma-${ctx.sessionId.slice(0, 12)}`;

  log.info({ sandbox: sandboxName, gateway, image, policyFile: policyFile || "(none)" }, "creating sandbox");

  // Delete-before-create: handle stale sandbox from previous session attempt
  if (sandboxExists(sandboxName, gateway)) {
    log.info({ sandbox: sandboxName }, "removing stale sandbox before re-create");
    try {
      execSync(
        `openshell ${openShellSandboxDeleteArgs(sandboxName, gateway).map(shellEscape).join(" ")}`,
        { stdio: "ignore", timeout: 10_000 },
      );
    } catch {
      log.warn({ sandbox: sandboxName }, "failed to delete stale sandbox, proceeding anyway");
    }
  }

  // Create sandbox with a long-running process (non-interactive).
  // `-- sleep infinity` keeps PID 1 alive so the container stays running.
  // We use spawn (non-blocking) because openshell create doesn't return
  // until PID 1 exits (interactive by default).
  const args = [
    "sandbox", "create",
    "-g", gateway,
    "--name", sandboxName,
    "--from", image,
    ...(policyFile ? ["--policy", policyFile] : []),
    "--", "sh", "-c", "sleep infinity",
  ];

  const child = spawn("openshell", args, {
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
    env: process.env as Record<string, string>,
  });

  // Capture stderr for diagnostics
  let createStderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    createStderr += chunk.toString();
  });

  // Don't let this child block Node's event loop exit
  child.unref();

  // Wait for sandbox to become ready (poll-based)
  try {
    await waitForReady(sandboxName, 30_000, gateway);
  } catch (err) {
    // Kill the spawn if it's still running
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
    const detail = createStderr || (err instanceof Error ? err.message : String(err));
    log.error({ sandbox: sandboxName, detail: detail.slice(0, 500) }, "sandbox create failed");
    throw new Error(`Failed to create OpenShell sandbox '${sandboxName}': ${detail.slice(0, 300)}`);
  }

  log.info({ sandbox: sandboxName }, "sandbox ready");

  // Initialize workspace directory inside sandbox
  try {
    execSync(
      `openshell ${openShellSandboxExecShellArgs(sandboxName, ["mkdir", "-p", workdir], gateway)}`,
      { stdio: "ignore", timeout: 10_000 },
    );
  } catch {
    // Best effort — image might already have it
  }

  return new OpenShellSandbox({
    name: sandboxName,
    gateway,
    image,
    policyFile: policyFile || undefined,
    homeDir,
    workdir,
  });
};

/**
 * Durable OpenShell lifecycle used by Environment Work workers. Unlike the
 * legacy factory above, attach never deletes an existing sandbox: a worker
 * restart reconnects by the serialized sandbox name.
 */
export class OpenShellManagedSandboxProvider implements ManagedSandboxProvider {
  readonly name = "openshell";
  readonly capabilities = {
    isolation: "container" as const,
    durableAttach: true,
    // OpenShell itself has no portable snapshot API. Workspace backup can
    // still be layered through SandboxOrchestrator, but it is not a provider
    // checkpoint and must not be advertised as one.
    durableCheckpoint: false,
    networkPolicy: true,
  };

  constructor(private readonly config: {
    gateway: string;
    image: string;
    policyFile?: string;
    homeDir: string;
    workdir: string;
  }) {}

  async create(
    input: ManagedSandboxScope & { generation: number },
  ): Promise<ManagedSandboxConnection> {
    const name = managedSandboxName(input.sessionId, input.generation);
    if (!sandboxExists(name, this.config.gateway)) await this.createSandbox(name);
    await waitForReady(name, 30_000, this.config.gateway);
    return this.connection(name, input.generation);
  }

  async attach(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<ManagedSandboxConnection> {
    if (!sandboxExists(input.handle.sandbox_id, this.config.gateway)) {
      throw new Error(`OpenShell sandbox ${input.handle.sandbox_id} is missing`);
    }
    await waitForReady(input.handle.sandbox_id, 30_000, this.config.gateway);
    return this.connection(input.handle.sandbox_id, input.handle.generation);
  }

  async health(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
  }): Promise<{ status: "healthy" | "unhealthy" | "missing"; reason?: string }> {
    if (!sandboxExists(input.handle.sandbox_id, this.config.gateway)) return { status: "missing" };
    try {
      const output = execSync(
        `openshell ${openShellSandboxGetArgs(input.handle.sandbox_id, this.config.gateway).map(shellEscape).join(" ")}`,
        {
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 5_000,
        },
      );
      return output.includes("Ready") || output.includes("Running")
        ? { status: "healthy" }
        : { status: "unhealthy", reason: output.slice(0, 300) };
    } catch (error) {
      return {
        status: "unhealthy",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async checkpoint(): Promise<null> {
    return null;
  }

  async restore(input: ManagedSandboxScope & {
    generation: number;
  }): Promise<ManagedSandboxConnection> {
    // The method is present to satisfy the uniform port; the capability flag
    // prevents the controller from selecting it for OpenShell.
    return this.create(input);
  }

  async destroy(input: ManagedSandboxScope & {
    handle: ManagedSandboxHandle;
    executor?: SandboxExecutor;
  }): Promise<void> {
    if (input.executor?.destroy) {
      await input.executor.destroy();
      return;
    }
    await this.executor(input.handle.sandbox_id).destroy();
  }

  private connection(name: string, generation: number): ManagedSandboxConnection {
    return {
      handle: {
        provider: this.name,
        sandbox_id: name,
        generation,
      },
      executor: this.executor(name),
    };
  }

  private executor(name: string): OpenShellSandbox {
    return new OpenShellSandbox({
      name,
      gateway: this.config.gateway,
      image: this.config.image,
      policyFile: this.config.policyFile,
      homeDir: this.config.homeDir,
      workdir: this.config.workdir,
    });
  }

  private async createSandbox(name: string): Promise<void> {
    const args = [
      "sandbox", "create",
      "-g", this.config.gateway,
      "--name", name,
      "--from", this.config.image,
      ...(this.config.policyFile ? ["--policy", this.config.policyFile] : []),
      "--", "sh", "-c", "sleep infinity",
    ];
    const child = spawn("openshell", args, {
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
      env: process.env as Record<string, string>,
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.unref();
    try {
      await waitForReady(name, 30_000, this.config.gateway);
    } catch (error) {
      try { child.kill("SIGTERM"); } catch { /* already gone */ }
      throw new Error(
        `Failed to create OpenShell sandbox ${name}: ${stderr || String(error)}`,
      );
    }
    try {
      execSync(`openshell ${openShellSandboxExecShellArgs(
        name,
        ["mkdir", "-p", this.config.workdir],
        this.config.gateway,
      )}`, {
        stdio: "ignore",
        timeout: 10_000,
      });
    } catch {
      // Best effort for images that provision the workspace themselves.
    }
  }
}

export function createOpenShellManagedSandboxProvider(
  env: SandboxFactoryEnv,
): OpenShellManagedSandboxProvider {
  const homeDir = env.OPENSHELL_HOME_DIR ?? "/sandbox";
  return new OpenShellManagedSandboxProvider({
    gateway: env.OPENSHELL_GATEWAY ?? "local",
    image: env.OPENSHELL_IMAGE ?? "ubuntu:22.04",
    policyFile: env.OPENSHELL_POLICY || undefined,
    homeDir,
    workdir: env.OPENSHELL_WORKDIR ?? homeDir,
  });
}

function managedSandboxName(sessionId: string, generation: number): string {
  const safe = sessionId.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  return `oma-${safe || "session"}-g${generation}`;
}

export function openShellSandboxExecArgs(
  name: string,
  command: readonly [string, ...string[]],
  gateway = "local",
): string[] {
  return [
    "sandbox",
    "exec",
    ...openShellGatewayArgs(gateway),
    "--name",
    name,
    "--",
    ...command,
  ];
}

function openShellSandboxExecShellArgs(
  name: string,
  command: readonly [string, ...string[]],
  gateway = "local",
): string {
  return openShellSandboxExecArgs(name, command, gateway).map(shellEscape).join(" ");
}

function openShellSandboxGetArgs(name: string, gateway: string): string[] {
  return ["sandbox", "get", ...openShellGatewayArgs(gateway), name];
}

function openShellSandboxDeleteArgs(name: string, gateway: string): string[] {
  return ["sandbox", "delete", ...openShellGatewayArgs(gateway), name];
}

/**
 * Preserve the existing local CLI invocation byte-for-byte. A remote gateway
 * must be explicit for every lifecycle and exec operation, otherwise the CLI
 * falls back to whichever gateway is active on the worker host.
 */
function openShellGatewayArgs(gateway: string): string[] {
  return gateway === "local" ? [] : ["-g", gateway];
}

// ── Shell escape helper ────────────────────────────────────────────────────

function runCheckedOpenShellCommand(input: {
  name: string;
  command: string;
  timeoutMs: number;
  signal?: AbortSignal;
  gateway: string;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(new Error("OpenShell command aborted before start"));
      return;
    }
    const child = spawn(
      "openshell",
      openShellSandboxExecArgs(input.name, ["sh", "-c", input.command], input.gateway),
      { stdio: ["ignore", "pipe", "pipe"], env: process.env as Record<string, string> },
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    const terminate = () => { try { child.kill("SIGTERM"); } catch { /* gone */ } };
    input.signal?.addEventListener("abort", terminate, { once: true });
    const timer = setTimeout(() => { timedOut = true; terminate(); }, input.timeoutMs);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.signal?.removeEventListener("abort", terminate);
      if (error) reject(error); else resolve(stdout);
    };
    child.once("error", (error) => finish(error));
    child.once("close", (code, signal) => {
      if (timedOut) finish(new Error(`OpenShell command timed out after ${input.timeoutMs}ms`));
      else if (input.signal?.aborted) finish(new Error("OpenShell command aborted after lease loss or stop"));
      else if (code !== 0) finish(new Error(
        `OpenShell command failed (${signal ?? `exit ${code}`}): ${stderr.slice(0, 1000)}`,
      ));
      else finish();
    });
  });
}

function shellEscape(s: string): string {
  // Single-quote wrap with inner single-quote escape
  return "'" + s.replace(/'/g, "'\\''") + "'";
}
