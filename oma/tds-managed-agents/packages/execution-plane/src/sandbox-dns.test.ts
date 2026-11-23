import { describe, expect, it } from "vitest";
import { assertSandboxDnsReport, validateSandboxDnsRequirement, ipv4InCidr } from "./sandbox-dns.js";

const requirement = { deployment_id: "corp", profile_id: "primary", revision: "1",
  checks: [{ hostname: "dns-health.corp.example", expected_cidrs: ["10.20.0.0/16"] }] };

describe("sandbox DNS contract", () => {
  it("bounds input and refuses shell interpolation, short names, invalid addresses and duplicate checks", () => {
    expect(() => validateSandboxDnsRequirement(requirement)).not.toThrow();
    for (const hostname of ["internal", "10.20.0.1", "$(id).corp.example", "a';id;.example", "*.example.com", "a..example", "UPPER.example"]) {
      expect(() => validateSandboxDnsRequirement({ ...requirement, checks: [{ hostname, expected_cidrs: ["10.0.0.0/8"] }] })).toThrow();
    }
    expect(() => validateSandboxDnsRequirement({ ...requirement, checks: [...requirement.checks, ...requirement.checks] })).toThrow();
    expect(() => validateSandboxDnsRequirement({ ...requirement, checks: [{ hostname: "a.example", expected_cidrs: ["999.0.0.1/24"] }] })).toThrow();
  });

  it("checks every returned address against the administrator's expected ranges", () => {
    expect(ipv4InCidr("10.20.1.255", "10.20.0.0/16")).toBe(true);
    expect(ipv4InCidr("10.21.1.1", "10.20.0.0/16")).toBe(false);
    expect(ipv4InCidr("bad", "0.0.0.0/0")).toBe(false);
    const report = { requirement, sandbox_id: "sb", generation: 1, checked_at: new Date().toISOString(),
      method: "getent_ahostsv4", answers: [{ hostname: requirement.checks[0].hostname, addresses: ["10.20.1.1"] }] };
    expect(() => assertSandboxDnsReport(report, requirement)).not.toThrow();
    expect(() => assertSandboxDnsReport({ ...report, answers: [{ ...report.answers[0], addresses: ["10.20.1.1", "8.8.8.8"] }] }, requirement)).toThrow();
    expect(() => assertSandboxDnsReport({ ...report, answers: [{ ...report.answers[0], addresses: [] }] }, requirement)).toThrow();
    expect(() => assertSandboxDnsReport({ ...report, requirement: { ...requirement, revision: "2" } }, requirement)).toThrow();
  });
});
