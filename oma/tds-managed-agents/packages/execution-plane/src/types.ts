export type EnvironmentWorkState =
  | "queued"
  | "starting"
  | "active"
  | "stopping"
  | "stopped";

export interface SessionWorkData {
  type: "session";
  id: string;
}

export interface SandboxDestroyWorkData {
  type: "sandbox.destroy";
  id: string;
  operation_id?: string;
  sandbox_id: string;
  provider: string;
  generation: number;
}

export interface SandboxCreateWorkData {
  type: "sandbox.create";
  id: string;
  operation_id: string;
  provider: string;
  generation: number;
}

export interface SandboxDnsCheckWorkData {
  type: "sandbox.dns_check";
  id: string;
  operation_id: string;
  provider: string;
  generation: number;
  requirement: import("./sandbox-dns.js").SandboxDnsRequirement;
  /** Verification sandboxes have a provider TTL and are deleted before success. */
  verify_only: boolean;
  expires_at: number;
  sandbox_id?: string;
}

export interface SandboxExecWorkData {
  type: "sandbox.exec";
  id: string;
  operation_id: string;
  sandbox_id: string;
  provider: string;
  generation: number;
  command: string;
  timeout_ms?: number;
}

export interface SandboxReadFileWorkData {
  type: "sandbox.read_file";
  id: string;
  operation_id: string;
  sandbox_id: string;
  provider: string;
  generation: number;
  path: string;
}

export interface SandboxCollectOutputWorkData {
  type: "sandbox.collect_output";
  id: string;
  operation_id: string;
  sandbox_id: string;
  provider: string;
  generation: number;
  relative_path: string;
}

export interface SandboxWriteFileWorkData {
  type: "sandbox.write_file";
  id: string;
  operation_id: string;
  sandbox_id: string;
  provider: string;
  generation: number;
  path: string;
  content_base64: string;
}

// Bound queue payloads and per-worker decoding memory. Oversized single files
// continue through the existing single-file transport.
export const SANDBOX_WRITE_BATCH_MAX_FILES = 32;
export const SANDBOX_WRITE_BATCH_MAX_BYTES = 4 * 1024 * 1024;

export interface SandboxWriteFilesEntry {
  path: string;
  content_base64: string;
}

export interface SandboxWriteFilesWorkData {
  type: "sandbox.write_files";
  id: string;
  operation_id: string;
  sandbox_id: string;
  provider: string;
  generation: number;
  files: SandboxWriteFilesEntry[];
}

/** Validate before enqueue and again at the worker boundary, without decoding. */
export function validateSandboxWriteFiles(files: unknown): asserts files is SandboxWriteFilesEntry[] {
  if (!Array.isArray(files) || files.length === 0 || files.length > SANDBOX_WRITE_BATCH_MAX_FILES) {
    throw new Error("Invalid sandbox file batch count");
  }
  let bytes = 0;
  const paths = new Set<string>();
  for (const file of files) {
    if (!file || typeof file.path !== "string" || !file.path || file.path.length > 4096 ||
        file.path.includes("\0") || paths.has(file.path) || typeof file.content_base64 !== "string" ||
        file.content_base64.length > Math.ceil(SANDBOX_WRITE_BATCH_MAX_BYTES / 3) * 4 ||
        file.content_base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.content_base64)) {
      throw new Error("Invalid sandbox file batch entry");
    }
    paths.add(file.path);
    bytes += file.content_base64.length / 4 * 3 - (file.content_base64.endsWith("==") ? 2 : file.content_base64.endsWith("=") ? 1 : 0);
    if (bytes > SANDBOX_WRITE_BATCH_MAX_BYTES) throw new Error("Sandbox file batch exceeds byte limit");
  }
}

export type EnvironmentWorkData =
  | SessionWorkData
  | SandboxDestroyWorkData
  | SandboxCreateWorkData
  | SandboxDnsCheckWorkData
  | SandboxExecWorkData
  | SandboxReadFileWorkData
  | SandboxCollectOutputWorkData
  | SandboxWriteFileWorkData
  | SandboxWriteFilesWorkData;
export type EnvironmentWorkDataType = EnvironmentWorkData["type"];
export const ENVIRONMENT_WORK_DATA_TYPES = [
  "session",
  "sandbox.create",
  "sandbox.dns_check",
  "sandbox.exec",
  "sandbox.read_file",
  "sandbox.collect_output",
  "sandbox.write_file",
  "sandbox.write_files",
  "sandbox.destroy",
] as const satisfies readonly EnvironmentWorkDataType[];

export function isEnvironmentWorkDataType(
  value: string,
): value is EnvironmentWorkDataType {
  return (ENVIRONMENT_WORK_DATA_TYPES as readonly string[]).includes(value);
}

export function parseEnvironmentWorkDataTypes(
  raw: string | undefined,
): readonly EnvironmentWorkDataType[] | undefined | null {
  if (raw === undefined || raw.trim() === "") return undefined;
  const values = raw.split(",").map((value) => value.trim()).filter(Boolean);
  if (values.length === 0) return undefined;
  const unique = new Set<EnvironmentWorkDataType>();
  for (const value of values) {
    if (!isEnvironmentWorkDataType(value)) return null;
    unique.add(value);
  }
  return [...unique];
}

export interface EnvironmentWork {
  type: "work";
  id: string;
  lease_epoch: number;
  /** Internal scope populated by in-process adapters. Anthropic-compatible
   *  worker HTTP responses intentionally omit tenant identity. */
  tenant_id?: string;
  environment_id: string;
  data: EnvironmentWorkData;
  state: EnvironmentWorkState;
  metadata: Record<string, string>;
  created_at: string;
  acknowledged_at: string | null;
  started_at: string | null;
  latest_heartbeat_at: string | null;
  stop_requested_at: string | null;
  stopped_at: string | null;
}

export interface PolledEnvironmentWork extends EnvironmentWork {
  secret: string;
}

export interface WorkHeartbeatResponse {
  type: "work_heartbeat";
  last_heartbeat: string;
  lease_extended: boolean;
  state: EnvironmentWorkState;
  ttl_seconds: number;
}

export interface EnvironmentWorkRow {
  id: string;
  tenantId: string;
  environmentId: string;
  sessionId: string;
  state: EnvironmentWorkState;
  metadata: Record<string, string>;
  secret: string;
  leaseOwner: string | null;
  leaseEpoch: number;
  createdAtMs: number;
  acknowledgedAtMs: number | null;
  startedAtMs: number | null;
  latestHeartbeatAtMs: number | null;
  leaseExpiresAtMs: number | null;
  stopRequestedAtMs: number | null;
  stoppedAtMs: number | null;
}
