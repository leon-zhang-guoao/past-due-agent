import { createServer, type IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

type Credential = { authorization?: string; apiKey?: string; activeTenant?: string };
type ApiError = Error & { status?: number; code?: string };

function textResult(data: unknown, isError = false) {
  return { structuredContent: data as Record<string, unknown>, content: [{ type: "text" as const, text: JSON.stringify(data) }], ...(isError ? { isError: true } : {}) };
}

function createOperatorServer(baseUrl: string, credential: Credential) {
  const server = new McpServer({ name: "oma-operator", version: "0.1.0" });
  async function api(path: string, method = "GET", body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = {};
    if (credential.authorization) headers.authorization = credential.authorization;
    if (credential.apiKey) headers["x-api-key"] = credential.apiKey;
    if (credential.activeTenant) headers["x-active-tenant"] = credential.activeTenant;
    if (body !== undefined) headers["content-type"] = "application/json";
    Object.assign(headers, extraHeaders);
    const response = await fetch(new URL(path, baseUrl), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const raw = await response.text();
    let data: any;
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: "OMA returned a non-JSON response" }; }
    if (!response.ok) {
      const error = new Error(typeof data.error === "string" ? data.error : `OMA request failed (${response.status})`) as ApiError;
      error.status = response.status;
      error.code = response.status === 403 ? "forbidden" : response.status === 404 ? "not_found" : response.status === 409 ? "conflict" : "oma_request_failed";
      throw error;
    }
    return data;
  }
  const wrapped = async (run: () => Promise<unknown>) => {
    try { return textResult(await run()); }
    catch (cause) {
      const error = cause as ApiError;
      return textResult({ error: { code: error.code ?? "operator_error", message: error.message } }, true);
    }
  };

  server.tool("list_agents", "List Agents visible to the authenticated OMA principal.", {
    query: z.string().optional(), cursor: z.string().optional(), limit: z.number().int().min(1).max(100).optional(),
  }, (input) => wrapped(async () => api(`/v1/agents?${new URLSearchParams({ ...(input.query ? { q: input.query } : {}), ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.limit ? { limit: String(input.limit) } : {}) })}`)));

  server.tool("get_agent", "Read an authorized Agent configuration view. Use Builder MCP for changes.", {
    agent_id: z.string().min(1), version: z.number().int().positive().optional(),
  }, (input) => wrapped(() => api(`/v1/agents/${encodeURIComponent(input.agent_id)}${input.version ? `/versions/${input.version}` : ""}`)));

  server.tool("create_session", "Create a Session using the caller's OMA permissions.", {
    agent_id: z.string().min(1), agent_version: z.number().int().positive().optional(), environment_id: z.string().optional(), title: z.string().optional(), idempotency_key: z.string().min(1),
  }, (input) => wrapped(async () => {
    const session = await api("/v1/sessions", "POST", { agent: { id: input.agent_id, ...(input.agent_version ? { version: input.agent_version } : {}) }, ...(input.environment_id ? { environment_id: input.environment_id } : {}), ...(input.title ? { title: input.title } : {}) }, { "idempotency-key": input.idempotency_key });
    return { session, resolved_agent_version: (session as any).agent_version ?? (session as any).agent?.version ?? null, resolved_environment_id: (session as any).environment_id ?? null };
  }));

  server.tool("send_message", "Append a user message to an authorized Session. Acceptance does not mean work is complete.", {
    session_id: z.string().min(1), content: z.array(z.object({ type: z.string(), text: z.string().optional() }).passthrough()).min(1), client_message_id: z.string().min(1),
  }, (input) => wrapped(async () => {
    await api(`/v1/sessions/${encodeURIComponent(input.session_id)}/events`, "POST", { events: [{ type: "user.message", id: input.client_message_id, content: input.content }] });
    return { session_id: input.session_id, message_id: input.client_message_id, status: "accepted" };
  }));

  server.tool("get_session", "Read Session status. Conversation status does not imply background work completion.", { session_id: z.string().min(1) }, (input) => wrapped(() => api(`/v1/sessions/${encodeURIComponent(input.session_id)}`)));

  server.tool("list_session_events", "Read a bounded page of persisted Session events.", {
    session_id: z.string().min(1), after_seq: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(100).optional(),
  }, (input) => wrapped(() => api(`/v1/sessions/${encodeURIComponent(input.session_id)}/events?${new URLSearchParams({ order: "asc", ...(input.after_seq !== undefined ? { after_seq: String(input.after_seq) } : {}), ...(input.limit ? { limit: String(input.limit) } : {}) })}`)));

  server.tool("wait_session_update", "Wait for a bounded period by polling persisted events; timeout returns a resumable cursor.", {
    session_id: z.string().min(1), after_seq: z.number().int().min(0).optional(), wait_ms: z.number().int().min(0).max(30000),
  }, (input) => wrapped(async () => {
    const deadline = Date.now() + input.wait_ms;
    let cursor = input.after_seq ?? 0;
    do {
      const page = await api(`/v1/sessions/${encodeURIComponent(input.session_id)}/events?${new URLSearchParams({ order: "asc", after_seq: String(cursor), limit: "100" })}`) as any;
      const items = Array.isArray(page.data) ? page.data : [];
      if (items.length) return { status: "updated", events: items, next_cursor: items.at(-1)?.seq ?? cursor };
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(500, deadline - Date.now())));
    } while (true);
    const session = await api(`/v1/sessions/${encodeURIComponent(input.session_id)}`) as any;
    return { status: "timed_out", session, next_cursor: cursor };
  }));

  server.tool("get_session_result", "Read result by exact message or execution reference. Generic result projections are not available yet.", {
    session_id: z.string().min(1), message_id: z.string().optional(), execution_id: z.string().optional(),
  }, async (input) => {
    if (!!input.message_id === !!input.execution_id) return textResult({ error: { code: "invalid_input", message: "Provide exactly one of message_id or execution_id." } }, true);
    return wrapped(async () => {
      await api(`/v1/sessions/${encodeURIComponent(input.session_id)}`);
      return { session_id: input.session_id, ...(input.message_id ? { message_id: input.message_id } : { execution_id: input.execution_id }), status: "unsupported", result: null, message: "No generic execution result projection is registered for this source." };
    });
  });

  server.tool("interrupt_session", "Request Session interruption. This does not imply background executions were cancelled or rolled back.", {
    session_id: z.string().min(1), reason: z.string().optional(), idempotency_key: z.string().min(1),
  }, (input) => wrapped(async () => {
    await api(`/v1/sessions/${encodeURIComponent(input.session_id)}/events`, "POST", { events: [{ type: "user.interrupt", id: input.idempotency_key, ...(input.reason ? { reason: input.reason } : {}) }] });
    return { session_id: input.session_id, status: "interrupt_accepted", execution_cancellation: "unsupported" };
  }));

  server.tool("respond_to_action", "Resolve a supported pending action through OMA's typed Session event contract.", {
    session_id: z.string().min(1), action_id: z.string().min(1), expected_revision: z.number().int().positive(), response: z.record(z.string(), z.unknown()), idempotency_key: z.string().min(1),
  }, async () => textResult({ error: { code: "unsupported", message: "No generic revisioned action resolver is registered." } }, true));
  return server;
}

function readCredential(request: IncomingMessage): Credential | null {
  const authorization = request.headers.authorization;
  const apiKey = request.headers["x-api-key"];
  if ((!authorization || !authorization.startsWith("Bearer ")) && typeof apiKey !== "string") return null;
  return { ...(typeof authorization === "string" ? { authorization } : {}), ...(typeof apiKey === "string" ? { apiKey } : {}), ...(typeof request.headers["x-active-tenant"] === "string" ? { activeTenant: request.headers["x-active-tenant"] } : {}) };
}

export async function startOperatorMcpServer(port = Number(process.env.PORT ?? 3009), options: { host?: string; baseUrl?: string } = {}) {
  const baseUrl = options.baseUrl ?? process.env.OMA_BASE_URL;
  if (!baseUrl) throw new Error("OMA_BASE_URL is required for OMA Operator MCP");
  const httpServer = createServer(async (request, response) => {
    const path = request.url?.split("?")[0];
    if (path === "/healthz") { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ status: "ok", service: "oma-operator-mcp" })); return; }
    if (path !== "/mcp") { response.writeHead(404); response.end("Not found"); return; }
    const credential = readCredential(request);
    if (!credential) { response.writeHead(401, { "www-authenticate": "Bearer" }); response.end(JSON.stringify({ error: { code: "unauthorized", message: "Provide your OMA API key or delegated bearer token." } })); return; }
    const server = createOperatorServer(baseUrl, credential);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    try {
      await server.connect(transport);
      await transport.handleRequest(request, response);
      response.once("close", () => { void transport.close(); void server.close(); });
    } catch (error) {
      console.error("OMA Operator MCP request failed", error instanceof Error ? error.message : "unknown error");
      if (!response.headersSent) { response.writeHead(500, { "content-type": "application/json" }); response.end(JSON.stringify({ error: { code: "mcp_request_failed", message: "MCP request failed." } })); }
    }
  });
  await new Promise<void>((resolve) => httpServer.listen(port, options.host ?? process.env.HOST ?? "127.0.0.1", resolve));
  return httpServer;
}

if (process.argv[1]?.endsWith("index.ts")) void startOperatorMcpServer().then(() => console.log("OMA Operator MCP listening on /mcp"));
