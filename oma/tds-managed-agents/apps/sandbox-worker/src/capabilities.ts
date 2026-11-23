import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

export interface WorkerCapabilities {
  worker_runner: string;
  sandbox_provider: string;
  sandbox_dns_contract?: string;
  openshell_gateway?: string;
  openshell_backend?: string;
  openshell_image?: string;
  openshell_policy_path?: string;
  openshell_policy_sha256?: string;
  sandbox_home_dir?: string;
  /** Default directory for normal agent work and relative file paths. */
  sandbox_work_dir?: string;
  /** Directory where the runtime materializes file-backed custom skills. */
  sandbox_skills_dir?: string;
  /** `collectable` means a live sandbox can transfer one declared output on request. */
  session_outputs_mode?: string;
  /** Only present when session_outputs_mode has a usable mount path. */
  session_outputs_path?: string;
  session_outputs_workspace?: string;
  session_outputs_bundle?: string;
  /** `native` / `s3_fuse` / `synchronized` / `unsupported`. */
  memory_mount_mode?: string;
  /** Whether mount_path is resolved relative to sandbox_work_dir. */
  memory_mount_path_mode?: string;
  sandbox_command_sha256?: string;
  opensandbox_url?: string;
  opensandbox_image?: string;
  opensandbox_home_dir?: string;
  opensandbox_use_server_proxy?: string;
  /** Curated, declared image tools; never inferred from a Docker tag. */
  image_capabilities?: ImageCapabilities;
}

export interface ImageCapabilities {
  schema_version: 1;
  profile: string;
  runtimes: string[];
  tools: string[];
  browser: string[];
  file_formats: string[];
  network_clients: string[];
  intended_use: string[];
  limitations: string[];
}

export interface WorkerCapabilityReport {
  capabilities: WorkerCapabilities;
  fingerprint: string;
  header: string;
}

export function buildWorkerCapabilityReport(
  env: NodeJS.ProcessEnv,
): WorkerCapabilityReport {
  const provider = (
    env.OMA_SANDBOX_PROVIDER?.trim() ??
    env.SANDBOX_PROVIDER?.trim() ??
    env.OMA_WORKER_RUNNER?.trim() ??
    "openshell"
  ).toLowerCase();
  const isOpenShell = provider === "openshell";
  const isOpenSandbox = provider === "opensandbox";
  // The sandbox image must contain Python 3 for no-follow snapshots and
  // bounded reads. Operators opt in only after verifying that image contract.
  const canCollectOutput = (isOpenShell || isOpenSandbox) && env.OMA_SESSION_OUTPUT_COLLECTION === "1";
  if (canCollectOutput) {
    const maxBytes = Number(env.OMA_SESSION_ARTIFACT_MAX_BYTES ?? 32 * 1024 * 1024);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error("OMA_SESSION_ARTIFACT_MAX_BYTES must be a positive integer");
  }
  const openShellBackend = isOpenShell
    ? (optional(env.OMA_OPENSHELL_BACKEND)?.toLowerCase() ?? "cli")
    : undefined;
  const homeDir = isOpenShell
    ? (optional(env.OPENSHELL_HOME_DIR) ?? "/sandbox")
    : isOpenSandbox
      ? (optional(env.OPENSANDBOX_HOME_DIR) ?? "/sandbox")
      : undefined;
  const workDir = isOpenShell
    ? (optional(env.OPENSHELL_WORKDIR) ?? homeDir)
    : isOpenSandbox
      ? (optional(env.OPENSANDBOX_WORKDIR) ?? homeDir)
      : undefined;
  const capabilities = normalizeCapabilities({
    worker_runner: env.OMA_WORKER_RUNNER?.trim() || "openshell",
    sandbox_provider: provider,
    sandbox_dns_contract: isOpenSandbox ? "1" : undefined,
    openshell_gateway: isOpenShell
      ? (openShellBackend === "sdk" ? optional(env.OPENSHELL_GATEWAY_URL) : optional(env.OPENSHELL_GATEWAY))
      : undefined,
    openshell_backend: openShellBackend,
    openshell_image: isOpenShell ? (optional(env.OPENSHELL_IMAGE) ?? "ubuntu:22.04") : undefined,
    openshell_policy_path: isOpenShell ? optional(env.OPENSHELL_POLICY) : undefined,
    openshell_policy_sha256: isOpenShell ? fileSha256(optional(env.OPENSHELL_POLICY)) : undefined,
    sandbox_home_dir: homeDir,
    sandbox_work_dir: workDir,
    sandbox_skills_dir: workDir ? `${workDir.replace(/\/+$/, "")}/.skills` : undefined,
    session_outputs_mode: (isOpenShell || isOpenSandbox) ? (canCollectOutput ? "collectable" : "unsupported") : undefined,
    session_outputs_path: canCollectOutput && workDir ? `${workDir.replace(/\/+$/, "")}/outputs` : undefined,
    session_outputs_workspace: canCollectOutput && workDir?.startsWith("/") && workDir.replace(/\/+$/, "") ? "1" : undefined,
    session_outputs_bundle: canCollectOutput && workDir?.startsWith("/") && workDir !== "/" ? "1" : undefined,
    // Main-node materializes each attached store into the sandbox and
    // reconciles it after tool calls. The agent receives no storage
    // credentials; this is deliberately a synchronized local copy, not FUSE.
    memory_mount_mode: (isOpenShell || isOpenSandbox) ? "synchronized" : undefined,
    memory_mount_path_mode: (isOpenShell || isOpenSandbox) ? "relative_to_workdir" : undefined,
    sandbox_command_sha256: isOpenShell ? sha256Optional(optional(env.OMA_SANDBOX_COMMAND_JSON)) : undefined,
    opensandbox_url: isOpenSandbox ? optional(env.OPENSANDBOX_URL) : undefined,
    opensandbox_image: isOpenSandbox ? optional(env.OPENSANDBOX_IMAGE) : undefined,
    opensandbox_home_dir: isOpenSandbox ? (optional(env.OPENSANDBOX_HOME_DIR) ?? "/sandbox") : undefined,
    opensandbox_use_server_proxy: isOpenSandbox ? (optional(env.OPENSANDBOX_USE_SERVER_PROXY) ?? "true") : undefined,
    image_capabilities: isOpenSandbox ? parseImageCapabilities(env.OMA_IMAGE_CAPABILITIES_JSON) : undefined,
  });
  const json = JSON.stringify(capabilities);
  if (Buffer.byteLength(Buffer.from(json, "utf8").toString("base64url")) > 8192) {
    throw new Error("image capability report exceeds the 8192-byte worker header limit");
  }
  return {
    capabilities,
    fingerprint: createHash("sha256").update(json).digest("hex"),
    header: Buffer.from(json, "utf8").toString("base64url"),
  };
}

function normalizeCapabilities(
  capabilities: WorkerCapabilities,
): WorkerCapabilities {
  const out: Record<string, string | ImageCapabilities> = {};
  for (const key of Object.keys(capabilities).sort()) {
    const value = capabilities[key as keyof WorkerCapabilities];
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
    if (key === "image_capabilities" && value && typeof value === "object") {
      out[key] = value as ImageCapabilities;
    }
  }
  return out as unknown as WorkerCapabilities;
}

const IMAGE_CAPABILITY_LISTS = [
  "runtimes", "tools", "browser", "file_formats", "network_clients", "intended_use", "limitations",
] as const;

function parseImageCapabilities(raw: string | undefined): ImageCapabilities | undefined {
  if (!raw?.trim()) return undefined;
  if (Buffer.byteLength(raw, "utf8") > 4096) throw new Error("OMA_IMAGE_CAPABILITIES_JSON is too large");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error("OMA_IMAGE_CAPABILITIES_JSON must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("OMA_IMAGE_CAPABILITIES_JSON must be an object");
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema_version !== 1 || typeof record.profile !== "string" ||
      !/^oma-[a-z0-9-]{1,64}$/.test(record.profile)) {
    throw new Error("OMA_IMAGE_CAPABILITIES_JSON needs schema_version 1 and an oma-* profile");
  }
  const result: ImageCapabilities = {
    schema_version: 1,
    profile: record.profile,
    runtimes: [], tools: [], browser: [], file_formats: [], network_clients: [], intended_use: [], limitations: [],
  };
  for (const key of IMAGE_CAPABILITY_LISTS) {
    const values = record[key];
    if (!Array.isArray(values) || values.length > 32 ||
        !values.every((value) => typeof value === "string" && value.trim() === value &&
          value.length > 0 && value.length <= 120)) {
      throw new Error(`OMA_IMAGE_CAPABILITIES_JSON.${key} must be a short string list`);
    }
    result[key] = values;
  }
  if (Object.keys(record).some((key) => !["schema_version", "profile", ...IMAGE_CAPABILITY_LISTS].includes(key))) {
    throw new Error("OMA_IMAGE_CAPABILITIES_JSON contains an unsupported field");
  }
  return result;
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed || undefined;
}

function fileSha256(path: string | undefined): string | undefined {
  if (!path || !existsSync(path)) return undefined;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Optional(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return createHash("sha256").update(value).digest("hex");
}
