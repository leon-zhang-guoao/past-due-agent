import { describe, expect, it } from "vitest";
import { OmaApiBuilderPackageStore } from "./service.js";

describe("OmaApiBuilderPackageStore.createSkill", () => {
  it("preserves an OMA BLOCK validation report instead of treating it as a generic MCP failure", async () => {
    const store = new OmaApiBuilderPackageStore(
      new URL("https://oma.test"),
      "oma-key",
      async (input, init) => {
        expect(String(input)).toBe("https://oma.test/v1/skills");
        expect(init?.method).toBe("POST");
        expect(init?.headers).toMatchObject({ "x-api-key": "oma-key", "content-type": "application/json" });
        expect(JSON.parse(String(init?.body))).toMatchObject({ visibility: "workspace" });
        return new Response(JSON.stringify({
          error: "Skill upload blocked by 1 BLOCK finding(s).",
          governance: {
            status: "blocked",
            risk_tier: "BLOCK",
            findings: [{ rule_id: "hardcoded-credential", severity: "critical", file: "SKILL.md", message: "Possible hardcoded credential detected." }],
          },
        }), { status: 422, headers: { "content-type": "application/json" } });
      },
    );

    await expect(store.createSkill({
      files: [{ filename: "SKILL.md", content: "---\nname: demo\ndescription: demo\n---" }],
    })).resolves.toEqual({
      ok: false,
      status: 422,
      error: "Skill upload blocked by 1 BLOCK finding(s).",
      governance: {
        status: "blocked",
        risk_tier: "BLOCK",
        findings: [{ rule_id: "hardcoded-credential", severity: "critical", file: "SKILL.md", message: "Possible hardcoded credential detected." }],
      },
    });
  });

  it("rejects private visibility until the MCP client identity is available", async () => {
    let called = false;
    const store = new OmaApiBuilderPackageStore(
      new URL("https://oma.test"),
      "oma-key",
      async () => {
        called = true;
        return new Response("unexpected", { status: 500 });
      },
    );

    await expect(store.createSkill({
      visibility: "private",
      files: [{ filename: "SKILL.md", content: "---\nname: demo\ndescription: demo\n---" }],
    })).resolves.toEqual({
      ok: false,
      status: 422,
      error: "private visibility requires an MCP client identity.",
    });
    expect(called).toBe(false);
  });

  it("keeps an advisory T1/T2 governance report on a successful Skill creation", async () => {
    const store = new OmaApiBuilderPackageStore(
      new URL("https://oma.test"),
      "oma-key",
      async () => new Response(JSON.stringify({
        id: "skill_demo",
        name: "demo",
        governance: {
          status: "advisory",
          risk_tier: "T1",
          findings: [{ rule_id: "missing-scope", severity: "high", file: "SKILL.md", message: "Add an explicit scope." }],
        },
      }), { status: 201, headers: { "content-type": "application/json" } }),
    );

    await expect(store.createSkill({
      files: [{ filename: "SKILL.md", content: "---\nname: demo\ndescription: demo\n---" }],
    })).resolves.toEqual({
      ok: true,
      skill: {
        id: "skill_demo",
        name: "demo",
        governance: {
          status: "advisory",
          risk_tier: "T1",
          findings: [{ rule_id: "missing-scope", severity: "high", file: "SKILL.md", message: "Add an explicit scope." }],
        },
      },
    });
  });
});

describe("OmaApiBuilderPackageStore.listSkills", () => {
  it("discovers the canonical built-in catalog from OMA", async () => {
    const store = new OmaApiBuilderPackageStore(
      new URL("https://oma.test"),
      "oma-key",
      async (input, init) => {
        expect(String(input)).toBe("https://oma.test/v1/skills?source=anthropic");
        expect(init?.method).toBe("GET");
        return new Response(JSON.stringify({
          data: [{ id: "builtin_xlsx", source: "anthropic", name: "xlsx" }],
          has_more: false,
          next_page: null,
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    );

    await expect(store.listSkills({ source: "builtin" })).resolves.toEqual({
      data: [{ id: "builtin_xlsx", source: "anthropic", name: "xlsx" }],
      has_more: false,
      next_page: null,
    });
  });

  it("excludes private and retired Custom Skills from shared MCP discovery", async () => {
    const store = new OmaApiBuilderPackageStore(
      new URL("https://oma.test"),
      "oma-key",
      async () => new Response(JSON.stringify({
        data: [
          { id: "builtin_pdf", source: "anthropic", name: "pdf", visibility: "workspace" },
          { id: "skill_workspace", source: "custom", name: "workspace-guidance", visibility: "workspace" },
          { id: "skill_private", source: "custom", name: "legacy-private", visibility: "private" },
          { id: "skill_retired", source: "custom", name: "retired", visibility: "workspace", retired: true },
        ],
        has_more: false,
        next_page: null,
      }), { status: 200, headers: { "content-type": "application/json" } }),
    );

    await expect(store.listSkills()).resolves.toEqual({
      data: [
        { id: "builtin_pdf", source: "anthropic", name: "pdf", visibility: "workspace" },
        { id: "skill_workspace", source: "custom", name: "workspace-guidance", visibility: "workspace" },
      ],
      has_more: false,
      next_page: null,
    });
  });
});

it("returns Model Card selection metadata without forwarding provider configuration", async () => {
  const store = new OmaApiBuilderPackageStore(
    new URL("https://oma.example"),
    "oma-key",
    async (url) => {
      expect(String(url)).toBe("https://oma.example/v1/model_cards?limit=10&offset=20");
      return Response.json({
        data: [{
          id: "mc_workspace", model_id: "workspace-model", provider: "openai",
          is_default: true, supports_decisions: false, custom_headers: { authorization: "provider-secret" },
        }],
        has_more: true,
      });
    },
  );

  expect(await store.listModels(10, 20)).toEqual({
    data: [{
      model_card_id: "mc_workspace", model_id: "workspace-model",
      provider: "openai", is_default: true,
    }],
    has_more: true,
  });
});
