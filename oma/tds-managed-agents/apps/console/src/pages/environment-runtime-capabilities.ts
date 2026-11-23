export type RuntimeCapabilityState = "available" | "stale" | "unknown";

export interface RuntimeNetworkingPolicy {
  type?: "unrestricted" | "limited";
  allowed_hosts?: string[];
  allow_mcp_servers?: boolean;
  allow_package_managers?: boolean;
}

export interface RuntimeCapabilityWorker {
  status: "online" | "stale";
  capabilities?: Record<string, unknown> | null;
}

export interface RuntimeCapabilitiesPresentation {
  state: RuntimeCapabilityState;
  identity: Array<[label: string, value: string]>;
  access: Array<[label: string, value: string]>;
  policy: Array<[label: string, value: string]>;
  image: ImageCapabilities | null;
}

export interface ImageCapabilities {
  profile: string;
  runtimes: string[];
  tools: string[];
  browser: string[];
  file_formats: string[];
  network_clients: string[];
  intended_use: string[];
  limitations: string[];
}

export function imageCapabilities(value: unknown): ImageCapabilities | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.profile !== "string" || record.schema_version !== 1) return null;
  const fields = ["runtimes", "tools", "browser", "file_formats", "network_clients", "intended_use", "limitations"] as const;
  if (fields.some((field) => !Array.isArray(record[field]) ||
    !(record[field] as unknown[]).every((item) => typeof item === "string"))) return null;
  return record as unknown as ImageCapabilities;
}

/** Prefer live facts, but retain a stale report so the UI can explain its age. */
export function selectRuntimeReportingWorker<T extends RuntimeCapabilityWorker>(
  workers: readonly T[],
): T | undefined {
  return workers.find((worker) => worker.status === "online" && worker.capabilities)
    ?? workers.find((worker) => worker.capabilities);
}

/**
 * Produces the safe, human-facing subset of a worker's capability report.
 * Transport endpoints and policy hashes remain operational metadata and must
 * not be exposed from the Environment details surface.
 */
export function runtimeCapabilitiesPresentation(input: {
  workerStatus: "online" | "stale";
  capabilities: Record<string, unknown> | null | undefined;
  networking?: RuntimeNetworkingPolicy;
}): RuntimeCapabilitiesPresentation {
  if (!input.capabilities) {
    return { state: "unknown", identity: [], access: [], policy: policy(input.networking), image: null };
  }

  const capabilities = input.capabilities;
  const provider = text(capabilities.sandbox_provider);
  if (!provider) return { state: "unknown", identity: [], access: [], policy: policy(input.networking), image: null };

  const image = text(capabilities.opensandbox_image) ?? text(capabilities.openshell_image);
  const home = text(capabilities.opensandbox_home_dir) ?? text(capabilities.sandbox_home_dir);
  const workspace = text(capabilities.sandbox_work_dir);
  const skills = text(capabilities.sandbox_skills_dir);
  const sessionOutputs = text(capabilities.session_outputs_mode);
  const memoryMode = text(capabilities.memory_mount_mode);
  const memoryPathMode = text(capabilities.memory_mount_path_mode);

  return {
    state: input.workerStatus === "online" ? "available" : "stale",
    identity: compact([
      ["Provider", provider],
      ["Image", image],
    ]),
    access: compact([
      ["Home", home],
      ["Workspace", workspace],
      ["Skills", skills],
      ["Session outputs", sessionOutputs ? titleCase(sessionOutputs) : undefined],
      ["Memory", memoryMode ? titleCase(memoryMode) : undefined],
      ["Memory path", memoryPathMode ? memoryPathLabel(memoryPathMode) : undefined],
    ]),
    policy: policy(input.networking),
    image: imageCapabilities(capabilities.image_capabilities),
  };
}

function policy(networking: RuntimeNetworkingPolicy | undefined): Array<[string, string]> {
  if (!networking) return [];
  const hosts = networking.allowed_hosts?.filter((host) => host.trim()) ?? [];
  const network = networking.type === "limited"
    ? hosts.length > 0 ? `Limited to ${hosts.join(", ")}` : "Limited"
    : "Unrestricted";
  return [
    ["Network", network],
    ["MCP servers", networking.allow_mcp_servers ? "Allowed" : "Blocked"],
    ["Package managers", networking.allow_package_managers ? "Allowed" : "Blocked"],
  ];
}

function compact(entries: Array<[string, string | undefined]>): Array<[string, string]> {
  return entries.filter((entry): entry is [string, string] => !!entry[1]);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function titleCase(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function memoryPathLabel(value: string): string {
  if (value === "relative_to_workdir") return "Relative to workdir";
  return titleCase(value);
}
