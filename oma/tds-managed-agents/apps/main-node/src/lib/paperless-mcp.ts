import type { PaperlessPrincipal } from "./paperless-connection-store.js";
import type { PaperlessDocumentService } from "./paperless-document.js";

/** Reserved internal MCP host. Never send requests for it to the network. */
export const PAPERLESS_MCP_HOST = "paperless.oma.internal";

/** A connection-specific URL is saved on the Agent; it contains no credential. */
export function paperlessMcpConnectionId(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.hostname !== PAPERLESS_MCP_HOST || url.port || url.username || url.password || url.search || url.hash) return null;
    const match = /^\/([a-zA-Z0-9_-]{1,120})\/mcp\/?$/.exec(url.pathname);
    return match?.[1] ?? null;
  } catch { return null; }
}

const tools = [
  { name: "search_documents", description: "Search authorized Paperless documents. Results are metadata only and do not grant Session attachment.",
    inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 } }, required: ["query"], additionalProperties: false } },
  { name: "get_document_metadata", description: "Inspect metadata of one authorized Paperless document. Use the pinned Session resource API to attach bytes.",
    inputSchema: { type: "object", properties: { document_id: { type: "integer", minimum: 1 } }, required: ["document_id"], additionalProperties: false } },
];

function rpc(id: unknown, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, result });
}
function error(id: unknown, code: number, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

/** Stateless Streamable HTTP MCP facade. The Node proxy supplies verified identity. */
export async function handlePaperlessMcpRequest(input: {
  request: Request;
  tenantId: string;
  connectionId: string;
  principals: PaperlessPrincipal[];
  service: PaperlessDocumentService;
}): Promise<Response> {
  if (input.request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  let message: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: { name?: unknown; arguments?: unknown } };
  try { message = await input.request.json(); } catch { return error(null, -32700, "Invalid JSON"); }
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") return error(message?.id, -32600, "Invalid MCP request");
  try {
    await input.service.authorizeSearch(input.tenantId, input.connectionId, input.principals);
    if (message.method === "initialize") return rpc(message.id, {
      protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "oma-paperless", version: "1.0.0" },
    });
    if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (message.method === "ping") return rpc(message.id, {});
    if (message.method === "tools/list") return rpc(message.id, { tools });
    if (message.method !== "tools/call") return error(message.id, -32601, "Unknown MCP method");
    const args = message.params?.arguments;
    if (!args || typeof args !== "object" || Array.isArray(args)) return error(message.id, -32602, "Invalid tool arguments");
    const values = args as Record<string, unknown>;
    let result: unknown;
    if (message.params?.name === "search_documents") {
      if (typeof values.query !== "string" || Object.keys(values).some((key) => key !== "query")) return error(message.id, -32602, "Invalid search arguments");
      result = await input.service.search(input.tenantId, input.connectionId, input.principals[0]!, values.query);
    } else if (message.params?.name === "get_document_metadata") {
      if (!Number.isSafeInteger(values.document_id) || Object.keys(values).some((key) => key !== "document_id")) return error(message.id, -32602, "Invalid metadata arguments");
      result = await input.service.metadata(input.tenantId, input.connectionId, input.principals[0]!, values.document_id as number);
    } else return error(message.id, -32601, "Unknown MCP tool");
    return rpc(message.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : "Paperless request failed";
    return error(message.id, -32000, detail);
  }
}
