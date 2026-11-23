import { describe, expect, it } from "vitest";

import { diffAgentVersions } from "./agent-version-diff";

const base = {
  id: "agent_1",
  name: "Past due analyst",
  model: "gpt-5.4-mini",
  version: 1,
  created_at: "2026-09-01T00:00:00.000Z",
};

describe("diffAgentVersions", () => {
  it("summarizes business-facing changes and preserves exact paths", () => {
    const result = diffAgentVersions(
      { ...base, system: "Analyze past due", skills: [{ skill_id: "pdf" }], mcp_servers: [{ name: "atlas" }] },
      { ...base, version: 2, model: "gpt-5.6-luna", system: "Analyze and alert", skills: [{ skill_id: "xlsx" }], mcp_servers: [{ name: "atlas" }, { name: "crm" }] },
    );

    expect(result.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Model", summary: "gpt-5.4-mini → gpt-5.6-luna" }),
      expect.objectContaining({ label: "Business instructions" }),
      expect.objectContaining({ label: "Skills", summary: expect.stringContaining("Added xlsx") }),
      expect.objectContaining({ label: "Connected systems", summary: expect.stringContaining("Added crm") }),
    ]));
    expect(result.jsonChanges.map((change) => change.path)).toEqual(expect.arrayContaining([
      "model",
      "system",
      'skills["pdf"]',
      'skills["xlsx"]',
      'mcp_servers["crm"]',
    ]));
  });

  it("reports configuration changes within an existing MCP server", () => {
    const result = diffAgentVersions(
      {
        ...base,
        mcp_servers: [{
          name: "atlas",
          type: "sse",
          url: "https://atlas.example.test/sse",
          allowed_tools: ["search"],
        }],
      },
      {
        ...base,
        version: 2,
        mcp_servers: [{
          name: "atlas",
          type: "http",
          url: "https://atlas.example.test/mcp",
          allowed_tools: ["search", "query"],
        }],
      },
    );

    expect(result.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Connected systems", summary: expect.stringContaining("Updated atlas") }),
    ]));
    expect(result.jsonChanges.map((change) => change.path)).toEqual(expect.arrayContaining([
      'mcp_servers["atlas"].type',
      'mcp_servers["atlas"].url',
      'mcp_servers["atlas"].allowed_tools[1]',
    ]));
  });

  it("reports changes within existing Skills and Actions plus every mutable top-level field", () => {
    const result = diffAgentVersions(
      {
        ...base,
        skills: [{ skill_id: "skill_pdf", type: "custom", version: "v1" }],
        tools: [{ name: "review", type: "custom", description: "Review a document", input_schema: { type: "object" } }],
        metadata: { team: "finance" },
        enable_general_subagent: false,
      },
      {
        ...base,
        version: 2,
        skills: [{ skill_id: "skill_pdf", type: "custom", version: "v2" }],
        tools: [{ name: "review", type: "custom", description: "Review and score a document", input_schema: { type: "object", required: ["document"] } }],
        metadata: { team: "operations" },
        enable_general_subagent: true,
      },
    );

    expect(result.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Skills", summary: expect.stringContaining("Updated skill_pdf") }),
      expect.objectContaining({ label: "Actions", summary: expect.stringContaining("Updated review") }),
      expect.objectContaining({ label: "Metadata" }),
      expect.objectContaining({ label: "General subagent" }),
    ]));
    expect(result.jsonChanges.map((change) => change.path)).toEqual(expect.arrayContaining([
      'skills["skill_pdf"].version',
      'tools["review"].description',
      'tools["review"].input_schema.required',
      "metadata.team",
      "enable_general_subagent",
    ]));
  });
});
