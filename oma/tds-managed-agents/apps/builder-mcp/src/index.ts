import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { AgentPackageInput } from "@open-managed-agents/agent-packages";
import { InMemoryBuilderPackageStore, OmaApiBuilderPackageStore, type BuilderPackageStore, validatePackageForStorage } from "./service.js";

const modelSchema = z.union([
  z.string().min(1),
  z.object({ id: z.string().min(1), speed: z.string().min(1).optional() }),
]);

const packageSchema = z.object({
  name: z.string().min(1),
  display_name: z.string().min(1),
  description: z.string().optional(),
  agents: z.array(z.object({
    key: z.string().min(1),
    name: z.string().min(1),
    model: modelSchema,
    system: z.string(),
    harness: z.string().min(1).optional(),
    callable_agents: z.array(z.string().min(1)).optional(),
    callable_agent_versions: z.array(z.object({
      agent_id: z.string().trim().min(1),
      version: z.number().int().positive(),
      role: z.string().trim().min(1).max(2000),
      trigger: z.string().trim().min(1).max(2000),
      input: z.string().trim().min(1).max(2000),
      expected_output: z.string().trim().min(1).max(2000),
      on_failure: z.string().trim().min(1).max(2000),
    }).strict()).optional().describe("Concrete callable Agent versions already available to the publishing Workspace principal. One coordinator and one delegation layer."),
    skills: z.array(z.object({
      skill_id: z.string().min(1),
      type: z.string().min(1).optional(),
      version: z.string().min(1).optional(),
    }).strict()).optional(),
    mcp_servers: z.array(z.object({
      name: z.string().min(1),
      url: z.string().url(),
      allowed_tools: z.array(z.string().min(1)).optional(),
      denied_tools: z.array(z.string().min(1)).optional(),
    }).passthrough()).optional(),
  }).passthrough()).min(1),
  credential_requirements: z.array(z.object({
    key: z.string().min(1),
    description: z.string().min(1),
    required_scopes: z.array(z.string().min(1)),
  }).passthrough()).optional(),
}).passthrough();

const skillSchema = z.object({
  files: z.array(z.object({
    filename: z.string().min(1),
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).optional(),
  }).strict()).min(1),
  visibility: z.enum(["workspace", "private"]).optional(),
  display_title: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
}).strict();

function asText(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

export function createBuilderMcpServer(store: BuilderPackageStore = new InMemoryBuilderPackageStore()): McpServer {
  const server = new McpServer({ name: "oma-builder", version: "0.1.0" });

  server.tool("create_skill", "Create an OMA Skill using OMA's governed Skills API.", skillSchema.shape, async (input) => {
    const result = await store.createSkill(input);
    return result.ok ? asText(result.skill) : { ...asText(result), isError: true };
  });

  server.tool("list_skills", "Discover built-in and workspace-visible Custom Skills for Agent Package bindings.", {
    source: z.enum(["all", "builtin", "custom"]).optional(),
  }, async (input) => asText(await store.listSkills(input)));

  server.tool("list_models", "List configured Workspace Model Cards. Use model_id as the Package Agent model.", {
    limit: z.number().int().min(1).max(1000).default(100),
    offset: z.number().int().min(0).default(0),
  }, async ({ limit, offset }) => asText(await store.listModels(limit, offset)));

  server.tool("list_harnesses", "List OMA Harness IDs and capabilities for Agent Package configuration.", {},
    async () => asText(await store.listHarnesses()));

  server.tool("create_package_draft", "Create a portable OMA Agent Package draft. Discover models, Harnesses, and existing Skills with list_models, list_harnesses, and list_skills before choosing bindings.", packageSchema.shape, async (input) => {
    const validation = validatePackageForStorage(input as AgentPackageInput);
    if (!validation.valid) return { ...asText(validation), isError: true };
    return asText(await store.create(input as AgentPackageInput));
  });

  server.tool("validate_package", "Validate draft structure, model and Harness configuration, and concrete callable Agent references in the target OMA Workspace.", {
    package_id: z.string().min(1),
  }, async ({ package_id }) => {
    const validation = await store.validate(package_id);
    if (!validation) return { ...asText({ error: "Agent package not found." }), isError: true };
    return asText(validation);
  });

  server.tool("publish_package", "Install a validated Agent Package revision as formal OMA Agents.", {
    package_id: z.string().min(1),
  }, async ({ package_id }) => {
    const publication = await store.publish(package_id);
    if (!publication) return { ...asText({ error: "Agent package not found or publication is unavailable for this store." }), isError: true };
    return asText(publication);
  });

  server.tool("update_package_manifest", "Create the next immutable revision of an OMA Agent Package.", {
    package_id: z.string().min(1),
    ...packageSchema.shape,
  }, async ({ package_id, ...input }) => {
    const validation = validatePackageForStorage(input as AgentPackageInput);
    if (!validation.valid) return { ...asText(validation), isError: true };
    const draft = await store.update(package_id, input as AgentPackageInput);
    if (!draft) return { ...asText({ error: "Agent package not found." }), isError: true };
    return asText(draft);
  });

  return server;
}

export interface BuilderMcpServerOptions {
  /** Protect the remote MCP endpoint with Authorization: Bearer <apiKey>. */
  apiKey?: string;
  host?: string;
}

export async function startBuilderMcpServer(
  port = Number(process.env.PORT ?? 3008),
  store?: BuilderPackageStore,
  options: BuilderMcpServerOptions = {},
) {
  const resolvedStore = store ?? productionStore();
  const apiKey = options.apiKey ?? process.env.BUILDER_MCP_API_KEY;
  if (!store && !apiKey) {
    throw new Error("BUILDER_MCP_API_KEY is required to start the production OMA Builder MCP server");
  }

  const httpServer = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    if (path === "/healthz") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "ok", service: "oma-builder-mcp" }));
      return;
    }
    if (path === "/mcp") {
      if (apiKey && !isAuthorized(request.headers.authorization, apiKey)) {
        response.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
        response.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      // The MCP SDK requires a fresh transport per request in stateless mode.
      // Only the portable draft store is shared across requests.
      const server = createBuilderMcpServer(resolvedStore);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      try {
        await server.connect(transport);
        await transport.handleRequest(request, response);
        response.once("close", () => {
          void transport.close();
          void server.close();
        });
      } catch (error) {
        console.error("OMA Builder MCP request failed", error);
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: error instanceof Error ? error.message : "MCP request failed" }));
        }
      }
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "Not found" }));
  });
  await new Promise<void>((resolve) => httpServer.listen(port, options.host ?? process.env.HOST ?? "127.0.0.1", resolve));
  return httpServer;
}

function isAuthorized(header: string | undefined, expected: string): boolean {
  return header === `Bearer ${expected}`;
}

function productionStore(): BuilderPackageStore {
  const baseUrl = process.env.OMA_BASE_URL;
  const apiKey = process.env.OMA_API_KEY;
  if (!baseUrl || !apiKey) throw new Error("OMA_BASE_URL and OMA_API_KEY are required to start OMA Builder MCP");
  return new OmaApiBuilderPackageStore(new URL(baseUrl), apiKey);
}

if (process.argv[1]?.endsWith("index.ts")) {
  void startBuilderMcpServer().then(() => {
    console.log("OMA Builder MCP listening on /mcp");
  });
}
