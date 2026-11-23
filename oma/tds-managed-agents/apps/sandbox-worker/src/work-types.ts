import { parseEnvironmentWorkDataTypes } from "@open-managed-agents/execution-plane";

export function resolveWorkerWorkTypes(input: { provider: string; runner: string; configured?: string }) {
  const defaults = ["sandbox.create", "sandbox.exec", "sandbox.read_file", "sandbox.write_file", "sandbox.collect_output", "sandbox.destroy"];
  if (input.provider === "opensandbox" && input.runner === "opensandbox") defaults.push("sandbox.write_files", "sandbox.dns_check");
  const raw = input.configured ?? defaults.join(",");
  const parsed = parseEnvironmentWorkDataTypes(raw);
  if (!parsed?.length) throw new Error(`OMA_WORK_TYPES=${raw} is invalid`);
  if (parsed.includes("sandbox.write_files") && (input.provider !== "opensandbox" || input.runner !== "opensandbox")) {
    throw new Error("sandbox.write_files requires the OpenSandbox SDK worker");
  }
  if (parsed.includes("sandbox.dns_check") && (input.provider !== "opensandbox" || input.runner !== "opensandbox")) {
    throw new Error("sandbox.dns_check requires the OpenSandbox SDK worker");
  }
  return parsed;
}
