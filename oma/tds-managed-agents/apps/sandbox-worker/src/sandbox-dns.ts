import {
  assertSandboxDnsReport, sameSandboxDnsIdentity, validateSandboxDnsIdentity,
  validateSandboxDnsRequirement,
  type SandboxDnsIdentity, type SandboxDnsRequirement, type SandboxDnsReport,
} from "@open-managed-agents/execution-plane";

export function workerDnsDeclaration(env: NodeJS.ProcessEnv): SandboxDnsIdentity | undefined {
  const values = [env.OMA_DNS_DEPLOYMENT_ID, env.OMA_DNS_PROFILE_ID, env.OMA_DNS_REVISION];
  if (values.every((v) => !v?.trim())) return undefined;
  const value = { deployment_id: values[0]?.trim(), profile_id: values[1]?.trim(), revision: values[2]?.trim() };
  validateSandboxDnsIdentity(value);
  return value;
}

export function assertWorkerDns(declaration: SandboxDnsIdentity | undefined, requirement: SandboxDnsRequirement): void {
  validateSandboxDnsRequirement(requirement);
  if (!sameSandboxDnsIdentity(declaration, requirement)) {
    throw new Error("sandbox_dns_declaration_mismatch: align the OpenSandbox deployment and worker DNS declaration");
  }
}

/** Uses the guest's default application resolver (NSS), never dig @a chosen IP.
 * This is a behavior check, not proof of the upstream resolver's identity. */
export async function checkSandboxDns(
  connection: { sandboxId: string; exec(command: string, options: { timeoutMs?: number; signal?: AbortSignal }): Promise<string> },
  requirement: SandboxDnsRequirement,
  generation: number,
  signal: AbortSignal,
): Promise<SandboxDnsReport> {
  validateSandboxDnsRequirement(requirement);
  const deadline = Date.now() + 15_000;
  const boundedSignal = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const answers: SandboxDnsReport["answers"] = [];
  for (const check of requirement.checks) {
    boundedSignal.throwIfAborted();
    const output = await connection.exec(`LC_ALL=C getent ahostsv4 '${check.hostname}'`, {
      timeoutMs: Math.max(1, deadline - Date.now()), signal: boundedSignal,
    });
    if (output.length > 32_768) throw new Error("sandbox_dns_probe_output_too_large");
    const addresses = [...new Set(output.trim().split(/\n/).filter(Boolean).map((line) => line.trim().split(/\s+/)[0]))];
    answers.push({ hostname: check.hostname, addresses });
  }
  boundedSignal.throwIfAborted();
  const report: SandboxDnsReport = { requirement, sandbox_id: connection.sandboxId, generation,
    checked_at: new Date().toISOString(), method: "getent_ahostsv4", answers };
  assertSandboxDnsReport(report, requirement);
  return report;
}
