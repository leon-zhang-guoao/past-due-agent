import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const remoteUrl = process.env.OPEN_ATLAS_MCP_URL;
if (!remoteUrl) {
  throw new Error("OPEN_ATLAS_MCP_URL is required");
}

const bearerToken = process.env.OPEN_ATLAS_MCP_BEARER_TOKEN;
const headers = bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined;

const remote = new Client(
  { name: "open-atlas-mcp-bridge", version: "1.0.0" },
  { capabilities: {} },
);

const transport = new SSEClientTransport(new URL(remoteUrl), {
  eventSourceInit: headers ? { headers } : undefined,
  requestInit: headers ? { headers } : undefined,
});

await remote.connect(transport);

const server = new Server(
  { name: "open-atlas", version: "1.0.0" },
  {
    capabilities: {
      tools: {},
      prompts: {},
      resources: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => remote.listTools());
server.setRequestHandler(CallToolRequestSchema, async (request) => remote.callTool(request.params));
server.setRequestHandler(ListResourcesRequestSchema, async () => remote.listResources());
server.setRequestHandler(ReadResourceRequestSchema, async (request) => remote.readResource(request.params));
server.setRequestHandler(ListPromptsRequestSchema, async () => remote.listPrompts());
server.setRequestHandler(GetPromptRequestSchema, async (request) => remote.getPrompt(request.params));

const stdio = new StdioServerTransport();

process.on("SIGINT", async () => {
  try {
    await transport.close();
  } finally {
    process.exit(0);
  }
});

await server.connect(stdio);
