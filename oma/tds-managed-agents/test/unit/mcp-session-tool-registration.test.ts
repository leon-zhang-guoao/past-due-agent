import { afterEach, describe, expect, it, vi } from "vitest";

const mcpMocks = vi.hoisted(() => ({ createClient: vi.fn() }));

vi.mock("@ai-sdk/mcp", () => ({
  experimental_createMCPClient: mcpMocks.createClient,
}));

describe("Session MCP tool registration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mcpMocks.createClient.mockReset();
  });

  it("retries an MCP initialize using the server-supported protocol version", async () => {
    mcpMocks.createClient.mockImplementation(async (config: {
      transport: { url: string; fetch: typeof fetch };
    }) => ({
      tools: async () => {
        const { url, fetch: mcpFetch } = config.transport;
        const initialize = await mcpFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } },
          }),
        });
        const initializeBody = await initialize.json() as {
          result?: { protocolVersion?: string };
          error?: { message?: string };
        };
        if (!initialize.ok) throw new Error(initializeBody.error?.message ?? `HTTP ${initialize.status}`);

        const protocolVersion = initializeBody.result?.protocolVersion;
        const listed = await mcpFetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            ...(protocolVersion ? { "MCP-Protocol-Version": protocolVersion } : {}),
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        });
        if (!listed.ok) throw new Error(`HTTP ${listed.status}`);
        return {};
      },
    }));

    const { buildTools } = await import("../../apps/agent/src/harness/tools");
    const { TestSandbox } = await import("../../apps/agent/src/runtime/sandbox");
    const setupErrors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const observedRequests: Array<{ serverName: string | null; headers: Headers; body: string }> = [];
    const mcpBinding = {
      fetch: vi.fn(async (request: Request) => {
        const serverName = request.headers.get("x-oma-mcp-server");
        const bodyText = await request.clone().text();
        observedRequests.push({ serverName, headers: request.headers, body: bodyText });
        const body = JSON.parse(bodyText) as {
          id?: string | number;
          method?: string;
          params?: { protocolVersion?: string };
        };
        const protocolVersion = body.params?.protocolVersion
          ?? request.headers.get("MCP-Protocol-Version");

        if (body.method === "initialize" && serverName === "vertica" && protocolVersion === "2025-11-25") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            error: {
              code: -32600,
              message: "Bad Request: Unsupported protocol version: 2025-11-25. Supported versions: 2024-11-05, 2025-03-26, 2025-06-18",
            },
          }, { status: 400 });
        }

        if (body.method === "initialize") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: serverName ?? "server", version: "1" },
            },
          });
        }
        return Response.json({
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [{ name: "query", description: "Query the server", inputSchema: { type: "object", properties: {} } }] },
        });
      }),
    };

    const tools = await buildTools({
      id: "agent_mcp_versions",
      name: "MCP version test",
      model: "claude-sonnet-4-6",
      system: "",
      tools: [{ type: "agent_toolset_20260401" }],
      mcp_servers: [
        { name: "public", type: "http", url: "https://public.example.test/mcp" },
        { name: "vertica", type: "http", url: "https://vertica.example.test/mcp" },
      ],
      version: 1,
      created_at: new Date(0).toISOString(),
    }, new TestSandbox(), {
      ANTHROPIC_API_KEY: "sk-test",
      mcpBinding,
      tenantId: "tenant-test",
      sessionId: "session-test",
    });

    expect(Object.keys(tools), JSON.stringify(setupErrors.mock.calls)).toContain("mcp__public__query");
    expect(tools.mcp__vertica__query).toBeDefined();
    expect(observedRequests.some(({ serverName, headers, body }) =>
      serverName === "vertica"
      && headers.get("MCP-Protocol-Version") === "2025-06-18"
      && body.includes('"protocolVersion":"2025-06-18"'),
    )).toBe(true);
    expect(setupErrors).not.toHaveBeenCalled();
  });
});
