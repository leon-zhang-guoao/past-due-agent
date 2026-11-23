import { describe, expect, it } from "vitest";
import { createPackageDraft, validatePackage } from "@open-managed-agents/agent-packages";

describe("createPackageDraft", () => {
  it("creates a draft with explicit model and harness but no runtime bindings", () => {
    const draft = createPackageDraft({
      name: "digi-emt-eta",
      display_name: "Digi.EMT ETA",
      agents: [{
        key: "eta-supervisor",
        name: "ETA Supervisor",
        model: "claude-sonnet-4-6",
        harness: "default",
        system: "Coordinate ETA investigations.",
        skills: [{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }],
      }],
      credential_requirements: [{
        key: "open-atlas-autoeta-read",
        description: "Read-only access to the AutoETA service.",
        required_scopes: ["autoeta.read"],
      }],
    }, {
      idFactory: () => "pkg_digi_emt_eta",
      now: () => "2026-09-10T00:00:00.000Z",
    });

    expect(draft).toMatchObject({
      id: "pkg_digi_emt_eta",
      name: "digi-emt-eta",
      status: "draft",
      revision: 1,
      created_at: "2026-09-10T00:00:00.000Z",
      updated_at: "2026-09-10T00:00:00.000Z",
      agents: [{ key: "eta-supervisor", model: "claude-sonnet-4-6", harness: "default" }],
    });
    expect(JSON.stringify(draft)).not.toContain("environment_id");
    expect(JSON.stringify(draft)).not.toContain("vault_id");
    expect(draft.agents[0].skills).toEqual([{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }]);
  });
});

describe("validatePackage", () => {
  it("rejects a skill reference without a skill id", () => {
    const result = validatePackage({
      name: "digi-emt-eta",
      display_name: "Digi.EMT ETA",
      agents: [{
        key: "eta-supervisor",
        name: "ETA Supervisor",
        model: "claude-sonnet-4-6",
        system: "Coordinate ETA investigations.",
        skills: [{ version: "3" }],
      }],
    } as never);

    expect(result).toEqual({
      valid: false,
      issues: [{
        code: "invalid_skill_reference",
        path: "agents[0].skills[0]",
        message: "Skill references require a non-empty skill_id.",
      }],
    });
  });

  it("rejects callable-agent edges that leave the package", () => {
    const result = validatePackage({
      name: "digi-emt-eta",
      display_name: "Digi.EMT ETA",
      agents: [{
        key: "eta-supervisor",
        name: "ETA Supervisor",
        model: "claude-sonnet-4-6",
        system: "Coordinate ETA investigations.",
        callable_agents: ["missing-investigator"],
      }],
    });

    expect(result).toEqual({
      valid: false,
      issues: [{
        code: "unknown_agent_key",
        path: "agents[0].callable_agents[0]",
        message: 'Callable agent "missing-investigator" is not declared in this package.',
      }],
    });
  });

  it("rejects a secret embedded in an MCP binding", () => {
    const result = validatePackage({
      name: "digi-emt-eta",
      display_name: "Digi.EMT ETA",
      agents: [{
        key: "eta-supervisor",
        name: "ETA Supervisor",
        model: "claude-sonnet-4-6",
        system: "Coordinate ETA investigations.",
        mcp_servers: [{
          name: "open-atlas",
          url: "https://open-atlas.example/mcp",
          authorization_token: "do-not-store-me",
        }],
      }],
    } as never);

    expect(result).toEqual({
      valid: false,
      issues: [{
        code: "secret_field",
        path: "agents[0].mcp_servers[0].authorization_token",
        message: 'Agent packages cannot contain secret field "authorization_token".',
      }],
    });
  });
});
