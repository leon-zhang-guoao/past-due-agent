/** Deployment DNS is administrator-managed; this contract carries a requirement,
 * not a request to change resolvers or grant network access. */
export interface SandboxDnsIdentity {
  deployment_id: string;
  profile_id: string;
  revision: string;
}

export interface SandboxDnsRequirement extends SandboxDnsIdentity {
  checks: Array<{ hostname: string; expected_cidrs: string[] }>;
}

export interface SandboxDnsReport {
  requirement: SandboxDnsRequirement;
  sandbox_id: string;
  generation: number;
  checked_at: string;
  method: "getent_ahostsv4";
  answers: Array<{ hostname: string; addresses: string[] }>;
}

export const SANDBOX_DNS_METADATA_KEY = "oma.sandbox.dns_requirement";

export function validateSandboxDnsIdentity(value: unknown): asserts value is SandboxDnsIdentity {
  const v = value as SandboxDnsIdentity | null;
  if (!v || [v.deployment_id, v.profile_id, v.revision].some((s) =>
    typeof s !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(s))) {
    throw new Error("Invalid sandbox DNS deployment/profile/revision");
  }
}

export function validateSandboxDnsRequirement(value: unknown): asserts value is SandboxDnsRequirement {
  validateSandboxDnsIdentity(value);
  const v = value as SandboxDnsRequirement;
  if (!Array.isArray(v.checks) || v.checks.length < 1 || v.checks.length > 3 ||
      new Set(v.checks.map((c) => c?.hostname)).size !== v.checks.length) {
    throw new Error("Sandbox DNS requires 1–3 distinct FQDN checks");
  }
  for (const check of v.checks) {
    if (!check || typeof check.hostname !== "string" || check.hostname.length > 253 ||
        !check.hostname.includes(".") || ipv4InCidr(check.hostname, "0.0.0.0/0") || check.hostname !== check.hostname.toLowerCase() ||
        !check.hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        !Array.isArray(check.expected_cidrs) || check.expected_cidrs.length < 1 || check.expected_cidrs.length > 8) {
      throw new Error("Invalid sandbox DNS FQDN or expected CIDRs");
    }
    for (const cidr of check.expected_cidrs) parseCidr(cidr);
  }
}

export function sameSandboxDnsIdentity(a: SandboxDnsIdentity | null | undefined, b: SandboxDnsIdentity): boolean {
  return !!a && a.deployment_id === b.deployment_id && a.profile_id === b.profile_id && a.revision === b.revision;
}

export function dnsRequirementFromMetadata(metadata: Record<string, string>): SandboxDnsRequirement | undefined {
  const raw = metadata[SANDBOX_DNS_METADATA_KEY];
  if (raw === undefined) return undefined;
  if (raw.length > 4096) throw new Error("Sandbox DNS requirement is too large");
  const value: unknown = JSON.parse(raw);
  validateSandboxDnsRequirement(value);
  return value;
}

export function assertSandboxDnsReport(value: unknown, requirement: SandboxDnsRequirement): asserts value is SandboxDnsReport {
  const report = value as SandboxDnsReport | null;
  if (!report || JSON.stringify(report.requirement) !== JSON.stringify(requirement) ||
      typeof report.sandbox_id !== "string" || !report.sandbox_id || !Number.isInteger(report.generation) || report.generation < 1 ||
      report.method !== "getent_ahostsv4" || !Number.isFinite(Date.parse(report.checked_at)) ||
      !Array.isArray(report.answers) || report.answers.length !== requirement.checks.length) {
    throw new Error("Invalid sandbox DNS report");
  }
  for (let i = 0; i < requirement.checks.length; i++) {
    const answer = report.answers[i];
    const check = requirement.checks[i];
    if (!answer || answer.hostname !== check.hostname || !Array.isArray(answer.addresses) ||
        answer.addresses.length < 1 || answer.addresses.length > 64 ||
        answer.addresses.some((ip) => !check.expected_cidrs.some((cidr) => ipv4InCidr(ip, cidr)))) {
      throw new Error(`Sandbox DNS returned unexpected addresses for ${check.hostname}`);
    }
  }
}

function ipv4(value: string): number {
  if (typeof value !== "string" || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(value)) throw new Error("Invalid IPv4 address");
  const parts = value.split(".").map(Number);
  if (parts.some((n) => n > 255)) throw new Error("Invalid IPv4 address");
  return parts.reduce((n, p) => ((n << 8) | p) >>> 0, 0);
}

function parseCidr(cidr: string): [number, number] {
  if (typeof cidr !== "string" || !/^.+\/(?:[0-9]|[12][0-9]|3[0-2])$/.test(cidr)) throw new Error("Invalid IPv4 CIDR");
  const [address, prefix] = cidr.split("/");
  const bits = Number(prefix);
  return [ipv4(address), bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0];
}

export function ipv4InCidr(address: string, cidr: string): boolean {
  try {
    const [network, mask] = parseCidr(cidr);
    return (ipv4(address) & mask) === (network & mask);
  } catch { return false; }
}
