import type { SessionExecutionRunner } from "@open-managed-agents/execution-plane";
import { createOpenShellManagedSandboxProvider } from "@open-managed-agents/sandbox/adapters/openshell";
import { OpenShellSessionRunner, parseSandboxCommand } from "./openshell-session-runner.js";
import { createOpenShellSdkManagedSandboxProvider } from "./openshell-sdk-provider.js";
import { OpenSandboxSdkClient, OpenSandboxSessionRunner } from "./opensandbox-session-runner.js";
import type { SandboxWorkerConfig } from "./config.js";
import { workerDnsDeclaration } from "./sandbox-dns.js";

/**
 * Provider-specific implementation seam for the independently deployed
 * sandbox worker.  The worker host owns OMA polling and leases; an adapter
 * owns only the local runtime (CLI/SDK, credentials, image and lifecycle).
 */
export interface SandboxRuntimeAdapter {
  readonly provider: string;
  createRunner(input: SandboxRuntimeAdapterInput): SessionExecutionRunner;
}

export type OpenShellBackend = "cli" | "sdk";

export interface SandboxRuntimeAdapterInput {
  env: NodeJS.ProcessEnv;
  worker: SandboxWorkerConfig;
}

export function resolveSandboxRuntimeAdapter(
  env: NodeJS.ProcessEnv,
): SandboxRuntimeAdapter {
  const provider = requiredProvider(env);
  const adapter = adapters.get(provider);
  if (!adapter) {
    throw new Error(
      `OMA_SANDBOX_PROVIDER=${provider} is not supported; valid: ${[...adapters.keys()].join(", ")}`,
    );
  }
  return adapter;
}

export function createSandboxRuntimeRunner(
  input: SandboxRuntimeAdapterInput,
): { adapter: SandboxRuntimeAdapter; runner: SessionExecutionRunner } {
  const adapter = resolveSandboxRuntimeAdapter(input.env);
  return { adapter, runner: adapter.createRunner(input) };
}

/** Provider is intentionally singular: one worker process == one runtime. */
export function requiredProvider(env: NodeJS.ProcessEnv): string {
  const modern = env.OMA_SANDBOX_PROVIDER?.trim();
  const legacy = env.SANDBOX_PROVIDER?.trim();
  const provider = modern ?? legacy ?? env.OMA_WORKER_RUNNER?.trim() ?? "openshell";
  if (modern && legacy && modern !== legacy) {
    throw new Error(
      `OMA_SANDBOX_PROVIDER=${modern} conflicts with legacy SANDBOX_PROVIDER=${legacy}`,
    );
  }
  return provider.toLowerCase();
}

/**
 * Resolve the OpenShell implementation without changing the legacy default.
 *
 * CLI remains the default. The SDK backend is opt-in so deployments can
 * validate remote gateway connectivity independently before migrating.
 */
export function requiredOpenShellBackend(env: NodeJS.ProcessEnv): OpenShellBackend {
  const value = env.OMA_OPENSHELL_BACKEND?.trim().toLowerCase() || "cli";
  if (value !== "cli" && value !== "sdk") {
    throw new Error(
      `OMA_OPENSHELL_BACKEND=${value} is invalid; expected cli|sdk`,
    );
  }
  return value;
}

export const openshellAdapter: SandboxRuntimeAdapter = {
  provider: "openshell",
  createRunner({ env, worker }) {
    const backend = requiredOpenShellBackend(env);
    return new OpenShellSessionRunner({
      provider: backend === "sdk"
        ? createOpenShellSdkManagedSandboxProvider(env)
        : createOpenShellManagedSandboxProvider(env),
      controlPlaneUrl: worker.baseUrl,
      environmentKey: worker.environmentKey,
      workerName: worker.workerName,
      image: env.OPENSHELL_IMAGE ?? "ubuntu:22.04",
      outputRoot: `${(env.OPENSHELL_WORKDIR?.trim() || env.OPENSHELL_HOME_DIR?.trim() || "/sandbox").replace(/\/+$/, "")}/outputs`,
      maxOutputBytes: Number(env.OMA_SESSION_ARTIFACT_MAX_BYTES ?? 32 * 1024 * 1024),
      command: parseSandboxCommand(env.OMA_SANDBOX_COMMAND_JSON),
    });
  },
};

export const opensandboxAdapter: SandboxRuntimeAdapter = {
  provider: "opensandbox",
  createRunner({ env, worker }) {
    const url = requiredEnv(env, "OPENSANDBOX_URL");
    const apiKey = firstNonEmpty(env.OPENSANDBOX_API_KEY, env.OPEN_SANDBOX_API_KEY);
    if (!apiKey) {
      throw new Error("OPENSANDBOX_API_KEY is required (OPEN_SANDBOX_API_KEY is accepted as an alias)");
    }
    const image = requiredEnv(env, "OPENSANDBOX_IMAGE");
    return new OpenSandboxSessionRunner({
      client: new OpenSandboxSdkClient({
        url,
        apiKey,
        image,
        // The OpenSandbox SDK calls this `workingDirectory`; accept the
        // same explicit workdir setting as OpenShell, while preserving the
        // existing home-dir value as the backward-compatible fallback.
        homeDir: env.OPENSANDBOX_WORKDIR?.trim() || env.OPENSANDBOX_HOME_DIR?.trim() || "/sandbox",
        useServerProxy: parseBoolean(env.OPENSANDBOX_USE_SERVER_PROXY, true),
        requestTimeoutSeconds: Number(env.OPENSANDBOX_REQUEST_TIMEOUT_SECONDS ?? 120),
      }),
      controlPlaneUrl: worker.baseUrl,
      environmentKey: worker.environmentKey,
      workerName: worker.workerName,
      image,
      outputRoot: `${(env.OPENSANDBOX_WORKDIR?.trim() || env.OPENSANDBOX_HOME_DIR?.trim() || "/sandbox").replace(/\/+$/, "")}/outputs`,
      maxOutputBytes: Number(env.OMA_SESSION_ARTIFACT_MAX_BYTES ?? 32 * 1024 * 1024),
      dnsDeclaration: workerDnsDeclaration(env),
    });
  },
};

// Keep the registry below the adapter declarations: ESM evaluates const
// initializers eagerly, so referring to either adapter above its declaration
// would enter the temporal-dead-zone during worker startup.
const adapters = new Map<string, SandboxRuntimeAdapter>([
  ["openshell", openshellAdapter],
  ["opensandbox", opensandboxAdapter],
]);

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.map((value) => value?.trim()).find(Boolean);
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (!value?.trim()) return fallback;
  if (/^(1|true|yes)$/i.test(value.trim())) return true;
  if (/^(0|false|no)$/i.test(value.trim())) return false;
  throw new Error(`Expected boolean environment variable, got ${value}`);
}
