import { describe, expect, it } from "vitest";

import { AGENT_TEMPLATES } from "../../apps/console/src/data/templates";
import { MCP_REGISTRY } from "../../apps/console/src/data/mcp-registry";

describe("Open Atlas analyst blueprint", () => {
  it("is placed beside the blank template", () => {
    expect(AGENT_TEMPLATES.slice(0, 2).map((entry) => entry.id)).toEqual([
      "blank",
      "open-atlas-analyst",
    ]);
  });

  it("uses execute_eql as its single primary query face", () => {
    const template = AGENT_TEMPLATES.find((entry) => entry.id === "open-atlas-analyst");

    expect(template).toBeDefined();
    expect(template?.mcpServers).toEqual([
      {
        name: "open_atlas",
        type: "http",
        url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
        allowed_tools: [
          "list_entities",
          "list_attributes",
          "search_attributes",
          "execute_eql",
          "analyze_result",
          "compute_metric",
          "plan_query",
        ],
      },
    ]);
    expect(template?.system).toContain("execute_eql is the primary query tool");
    expect(template?.system).not.toContain("query_data");
  });
});

it("registers Open Atlas as a bearer MCP integration with the same safe defaults", () => {
  const entry = MCP_REGISTRY.find((candidate) => candidate.id === "open_atlas");
  expect(entry).toMatchObject({
    url: "http://fca-vm-dev-edge-3.synnex.org:3009/mcp",
    default_auth: "bearer",
  });
  expect(entry?.allowed_tools).toContain("execute_eql");
  expect(entry?.allowed_tools).not.toContain("execute_mutation");
});

describe("CMA-derived built-in templates", () => {
  const expectedIds = [
    "cma-codebase-explorer",
    "data-analyst",
    "cma-personalized-assistant",
    "cma-issue-to-pr",
    "cma-fraud-review",
    "cma-sre-incident-responder",
    "cma-approval-gated-operations",
    "cma-grade-and-revise-writer",
  ];

  it("exposes each selected CMA pattern as a creatable Agent blueprint", () => {
    for (const id of expectedIds) {
      const template = AGENT_TEMPLATES.find((entry) => entry.id === id);
      expect(template).toMatchObject({ id, source: "cma" });
      expect(template?.system.length).toBeGreaterThan(100);
      expect(template?.setupRequirements?.length).toBeGreaterThan(0);
    }
  });

  it("uses Open Atlas for fraud-review retrieval without granting mutations", () => {
    const template = AGENT_TEMPLATES.find((entry) => entry.id === "cma-fraud-review");
    const allowed = template?.mcpServers.find((server) => server.name === "open_atlas")?.allowed_tools ?? [];

    expect(allowed).toContain("execute_eql");
    expect(allowed).not.toContain("execute_mutation");
    expect(template?.system).toContain("approved protected action");
  });
});
