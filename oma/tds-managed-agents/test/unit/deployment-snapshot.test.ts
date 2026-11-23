import { describe, expect, it } from "vitest";
import { buildAgentDeploymentSnapshot } from "@open-managed-agents/evals-runner";

describe("Agent Deployment snapshots", () => {
  it("requires an explicit sandbox provider for complete provenance", async () => {
    const snapshot = await buildAgentDeploymentSnapshot({
      agent: {
        id: "agent-test",
        version: 1,
        model: "test-model",
        system: "test system",
        tools: [],
      } as any,
      environmentId: "env-self-hosted",
      environment: {
        id: "env-self-hosted",
        config: { type: "self_hosted", kind: "self_hosted" },
      } as any,
      capturedAt: "2026-08-02T00:00:00.000Z",
    });

    expect(snapshot.provenance).toEqual({
      status: "partial",
      missing: ["sandbox_provider"],
    });
  });

  it("uses a platform-bound worker capability as sandbox provenance", async () => {
    const snapshot = await buildAgentDeploymentSnapshot({
      agent: {
        id: "agent-test",
        version: 1,
        model: "test-model",
        system: "test system",
        tools: [],
      } as any,
      environmentId: "env-self-hosted",
      environment: {
        id: "env-self-hosted",
        config: { type: "self_hosted", kind: "self_hosted" },
      } as any,
      runtimeBinding: {
        provider: "opensandbox",
        capability_fingerprint: "84949bf5debd49e9fd",
        capabilities: {
          worker_runner: "opensandbox",
          opensandbox_image: "oma/opensandbox:1",
        },
      },
      capturedAt: "2026-08-02T00:00:00.000Z",
    });

    expect(snapshot.environment).toMatchObject({
      sandbox: { provider: "opensandbox", runner: "opensandbox", image: "oma/opensandbox:1" },
      sandbox_capability_fingerprint: "84949bf5debd49e9fd",
    });
    expect(snapshot.provenance).toEqual({ status: "complete", missing: [] });
  });

  it("freezes the resolved model-card and harness implementation when available", async () => {
    const snapshot = await buildAgentDeploymentSnapshot({
      agent: { id: "agent-test", version: 1, model: "test-model", model_card_id: "mc-1", system: "test system", tools: [], harness: "default" } as any,
      environmentId: "env", environment: { id: "env", config: { type: "self_hosted", sandbox: { provider: "opensandbox" } } } as any,
      modelCard: { id: "mc-1", provider: "openai", model: "test-model", base_url: "https://example.test/v1" },
    });
    expect(snapshot.model.card_config_digest).toMatch(/^sha256:/);
    expect(snapshot.harness.implementation_digest).toMatch(/^sha256:/);
    expect(snapshot.provenance).toEqual({ status: "complete", missing: [] });
  });

  it("accepts a Skill only when its mounted content was resolved", async () => {
    const input = {
      agent: { id: "agent-test", version: 1, model: "test-model", system: "test system", tools: [], skills: [{ skill_id: "skill-1", type: "custom" }] } as any,
      environmentId: "env", environment: { id: "env", config: { type: "self_hosted", sandbox: { provider: "opensandbox" } } } as any,
    };
    const unresolved = await buildAgentDeploymentSnapshot(input);
    expect(unresolved.provenance.missing).toContain("resolved_skill_content_digests");
    const resolved = await buildAgentDeploymentSnapshot({ ...input, resolvedSkillContent: { "skill-1": [{ filename: "SKILL.md", bytes: [1, 2, 3] }] } });
    expect(resolved.skills[0]?.content_digest).toMatch(/^sha256:/);
    expect(resolved.provenance).toEqual({ status: "complete", missing: [] });
  });
});
