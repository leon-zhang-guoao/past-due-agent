import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startBuilderMcpServer } from "./index.js";
import { InMemoryBuilderPackageStore } from "./service.js";

const servers: Array<Awaited<ReturnType<typeof startBuilderMcpServer>>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  })));
});

describe("OMA Builder MCP", () => {
  it("exposes a health check and protects the MCP endpoint when configured", async () => {
    const httpServer = await startBuilderMcpServer(0, new InMemoryBuilderPackageStore(), { apiKey: "builder-secret" });
    servers.push(httpServer);
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok", service: "oma-builder-mcp" });

    const unauthorized = await fetch(`${baseUrl}/mcp`, { method: "POST" });
    expect(unauthorized.status).toBe(401);

    const authorized = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { authorization: "Bearer builder-secret", "content-type": "application/json" },
      body: "not-json",
    });
    expect(authorized.status).not.toBe(401);
  });

  it("creates and validates an agent package over Streamable HTTP", async () => {
    const httpServer = await startBuilderMcpServer(0, new InMemoryBuilderPackageStore(), { apiKey: "builder-test" });
    servers.push(httpServer);
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");

    const client = new Client({ name: "builder-mcp-test", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/mcp`), {
      requestInit: { headers: { authorization: "Bearer builder-test" } },
    }));

    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
      "create_skill",
      "list_skills",
      "create_package_draft",
      "validate_package",
      "publish_package",
    ]));

    const handoff = {
      agent_id: "agent-researcher", version: 3, role: "Research", trigger: "A report is ready",
      input: "A sample report", expected_output: "Sources", on_failure: "Mark sources unavailable",
    };
    const create = tools.tools.find((tool) => tool.name === "create_package_draft");
    expect(JSON.stringify(create?.inputSchema)).toContain("callable_agent_versions");
    const created = await client.callTool({
      name: "create_package_draft",
      arguments: {
        name: "digi-emt-eta",
        display_name: "Digi.EMT ETA",
        agents: [{
          key: "eta-supervisor",
          name: "ETA Supervisor",
          model: "claude-sonnet-4-6",
          system: "Coordinate ETA investigations.",
          skills: [{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }],
          callable_agent_versions: [handoff],
        }],
      },
    });
    const draft = JSON.parse(((created as { content: Array<{ text: string }> }).content[0]).text) as {
      id: string;
      status: string;
      agents: Array<{ skills?: Array<{ skill_id: string; type?: string; version?: string }> }>;
    };
    expect(draft.status).toBe("draft");
    expect(draft.agents[0]).toMatchObject({ callable_agent_versions: [handoff] });
    expect(draft.agents[0].skills).toEqual([{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }]);

    const validation = await client.callTool({ name: "validate_package", arguments: { package_id: draft.id } });
    expect(JSON.parse(((validation as { content: Array<{ text: string }> }).content[0]).text)).toEqual({ valid: true, issues: [] });
    await client.close();
  });
});
