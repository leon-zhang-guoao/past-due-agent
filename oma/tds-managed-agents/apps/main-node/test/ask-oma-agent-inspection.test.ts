import { describe, expect, it } from "vitest";
import { buildAskOmaAgentInspectionEvidence } from "../src/lib/ask-oma-agent-inspection.js";

describe("Ask OMA Agent inspection evidence", () => {
  it("retains inspectable configuration while excluding direct credentials and arbitrary metadata", () => {
    const evidence = buildAskOmaAgentInspectionEvidence({
      id: "agent_1",
      name: "Sales analyst",
      version: 3,
      created_at: "2026-09-13T00:00:00.000Z",
      model: "gpt-test",
      harness: "strands",
      system: "Review sales data.",
      metadata: { password: "must-not-leak" },
      mcp_servers: [{
        name: "crm",
        type: "http",
        url: "https://crm.example/mcp",
        authorization_token: "must-not-leak",
        stdio: { command: "node", args: ["server.js"], env: { TOKEN: "must-not-leak" } },
      }],
      skills: [{ type: "custom", skill_id: "skill_sales", version: "latest" }],
    } as never);

    expect(evidence.agent).toMatchObject({
      id: "agent_1",
      harness: "strands",
      mcp_servers: [{ name: "crm", url: "https://crm.example/mcp", has_authorization_token: true, stdio: { command: "node", has_environment: true } }],
    });
    expect(JSON.stringify(evidence)).not.toContain("must-not-leak");
    expect(JSON.stringify(evidence)).not.toContain('"metadata"');
  });
});
