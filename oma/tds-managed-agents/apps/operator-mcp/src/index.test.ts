import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startOperatorMcpServer } from "./index.js";

const servers: Array<ReturnType<typeof createServer>> = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

describe("Operator MCP transport", () => {
  it("requires a caller credential and forwards it to OMA", async () => {
    let receivedKey = "";
    const oma = createServer((request, response) => {
      receivedKey = String(request.headers["x-api-key"] ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "agent-1", name: "Research" }] }));
    });
    await new Promise<void>((resolve) => oma.listen(0, "127.0.0.1", resolve));
    servers.push(oma);
    const omaAddress = oma.address();
    if (!omaAddress || typeof omaAddress === "string") throw new Error("OMA test server did not bind");
    const operator = await startOperatorMcpServer(0, { baseUrl: `http://127.0.0.1:${omaAddress.port}` });
    servers.push(operator);
    const address = operator.address();
    if (!address || typeof address === "string") throw new Error("Operator test server did not bind");
    const endpoint = new URL(`http://127.0.0.1:${address.port}/mcp`);

    const unauthorized = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) });
    expect(unauthorized.status).toBe(401);

    const client = new Client({ name: "operator-test", version: "1" });
    const transport = new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { "x-api-key": "caller-key" } } });
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toContain("list_agents");
    const result = await client.callTool({ name: "list_agents", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(receivedKey).toBe("caller-key");
    await client.close();
  });
});
