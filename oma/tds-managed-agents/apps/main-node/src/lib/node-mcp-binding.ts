import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { SessionService, SessionRow } from "@open-managed-agents/sessions-store";
import { log, logWarn, type AgentConfig, type CredentialConfig } from "@open-managed-agents/shared";
import {
  canonicalizeMcpServerUrl,
  credentialUpdatedAtMs,
  resolveMcpRequestHeadersFromCredential,
} from "./mcp-credentials.js";
import { withMcpOAuthRefresh, type McpOAuthRefreshStore } from "./mcp-oauth-refresh.js";
import { resolveMcpTransportType } from "./mcp-transport.js";
import {
  describeMcpEndpoint,
  describeMcpError,
  describeMcpHeaderNames,
} from "./mcp-observability.js";
import type { PaperlessPrincipal } from "./paperless-connection-store.js";
import type { PaperlessDocumentService } from "./paperless-document.js";
import { handlePaperlessMcpRequest, PAPERLESS_MCP_HOST, paperlessMcpConnectionId } from "./paperless-mcp.js";

type ProxyTarget = {
  upstreamHeaders: Record<string, string>;
  upstreamUrl: string;
  authSource: "direct_token" | "vault_credential" | "oma_paperless";
  authType: string;
  credentialId?: string;
  vaultId?: string;
  allowedTools?: string[];
  deniedTools?: string[];
  paperlessConnectionId?: string;
  refreshOAuth?: boolean;
};

type CredentialLookup = Pick<CredentialService, "listByVaults">;

function getMatchingServer(
  session: SessionRow,
  serverName: string,
  executingAgent?: AgentConfig,
): NonNullable<AgentConfig["mcp_servers"]>[number] | null {
  // A Session snapshots its root agent only. Callable agents execute in the
  // same Session but may declare their own MCP servers, so their binding must
  // resolve policy from the currently executing agent rather than falling
  // back to the root snapshot.
  const agent = executingAgent ?? session.agent_snapshot as AgentConfig | null;
  if (!agent) return null;
  const server = (agent.mcp_servers ?? []).find((s) => s.name === serverName);
  return server ?? null;
}

async function resolveNodeProxyTarget(
  tenantId: string,
  session: SessionRow,
  serverName: string,
  credentials: CredentialLookup,
  executingAgent?: AgentConfig,
): Promise<ProxyTarget | null> {
  const server = getMatchingServer(session, serverName, executingAgent);
  if (!server?.url) return null;

  const paperlessConnectionId = paperlessMcpConnectionId(server.url);
  if (paperlessConnectionId) {
    // The reserved host never accepts direct Agent tokens or Vault matching.
    if (server.authorization_token) return null;
    return { upstreamHeaders: {}, upstreamUrl: server.url, authSource: "oma_paperless",
      authType: "server_side_connection", paperlessConnectionId,
      allowedTools: server.allowed_tools, deniedTools: server.denied_tools };
  }
  try { if (new URL(server.url).hostname === PAPERLESS_MCP_HOST) return null; } catch { return null; }

  if (server.authorization_token) {
    return {
      upstreamHeaders: { authorization: `Bearer ${server.authorization_token}` },
      upstreamUrl: server.url,
      authSource: "direct_token",
      authType: "direct_bearer",
      allowedTools: server.allowed_tools,
      deniedTools: server.denied_tools,
    };
  }

  const targetUrl = canonicalizeMcpServerUrl(server.url);
  const vaultIds = session.vault_ids ?? [];
  if (!targetUrl || vaultIds.length === 0) return null;

  const grouped = await credentials.listByVaults({ tenantId, vaultIds }).catch(() => []);
  let best:
    | {
        headers: Record<string, string>;
        updatedAtMs: number;
        authType: string;
        credentialId: string;
        vaultId: string;
      }
    | undefined;

  for (const group of grouped) {
    for (const cred of group.credentials as Array<{
      id: string;
      auth?: CredentialConfig["auth"];
      archived_at?: string | null;
      updated_at?: string | number | null;
      created_at?: string | number | null;
    }>) {
      if (cred.archived_at) continue;
      const authUrl = cred.auth?.mcp_server_url
        ? canonicalizeMcpServerUrl(cred.auth.mcp_server_url)
        : null;
      if (!authUrl || authUrl !== targetUrl) continue;
      const headers = resolveMcpRequestHeadersFromCredential(cred);
      if (!headers) continue;
      const updatedAtMs = credentialUpdatedAtMs(cred);
      if (!best || updatedAtMs > best.updatedAtMs) {
        best = {
          headers,
          updatedAtMs,
          authType: cred.auth?.type ?? "unknown",
          credentialId: cred.id,
          vaultId: group.vault_id,
        };
      }
    }
  }

  return best ? {
    upstreamHeaders: best.headers,
    upstreamUrl: server.url,
    authSource: "vault_credential",
    authType: best.authType,
    credentialId: best.credentialId,
    vaultId: best.vaultId,
    refreshOAuth: best.authType === "mcp_oauth" && resolveMcpTransportType(server.type) === "http",
    allowedTools: server.allowed_tools,
    deniedTools: server.denied_tools,
  } : null;
}

function isToolAllowed(target: ProxyTarget, toolName: string): boolean {
  if (target.deniedTools?.includes(toolName)) return false;
  return target.allowedTools === undefined || target.allowedTools.includes(toolName);
}

function jsonRpcError(id: unknown, message: string): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, error: { code: -32601, message } });
}

async function filterToolsListResponse(
  response: Response,
  target: ProxyTarget,
): Promise<Response> {
  if (target.allowedTools === undefined && target.deniedTools === undefined) return response;
  const contentType = response.headers.get("content-type") ?? "";
  const filterPayload = (input: unknown) => {
    if (!input || typeof input !== "object") return input;
    const payload = input as { result?: { tools?: Array<{ name?: string }> } };
    if (!payload?.result || !Array.isArray(payload.result.tools)) return payload;
    payload.result.tools = payload.result.tools.filter(
      (tool) => typeof tool.name === "string" && isToolAllowed(target, tool.name),
    );
    return payload;
  };
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const init = { status: response.status, statusText: response.statusText, headers };

  if (contentType.includes("application/json")) {
    const payload = filterPayload(await response.clone().json().catch(() => null));
    return payload ? new Response(JSON.stringify(payload), init) : response;
  }
  if (contentType.includes("text/event-stream")) {
    if (!response.body) return response;
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pending = "";
    const filterEvent = (event: string): string => {
      const lines = event.split(/\r?\n/);
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (!data) return event;
      try {
        const filtered = JSON.stringify(filterPayload(JSON.parse(data)));
        return [...lines.filter((line) => !line.startsWith("data:")), `data: ${filtered}`].join("\n");
      } catch {
        return event;
      }
    };
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        while (true) {
          const match = /\r?\n\r?\n/.exec(pending);
          if (!match || match.index === undefined) break;
          const event = pending.slice(0, match.index);
          pending = pending.slice(match.index + match[0].length);
          if (event.length > 1_048_576) {
            controller.error(new Error("MCP SSE event exceeded 1 MiB policy-filter limit"));
            return;
          }
          controller.enqueue(encoder.encode(`${filterEvent(event)}\n\n`));
        }
        if (pending.length > 1_048_576) {
          controller.error(new Error("MCP SSE event exceeded 1 MiB policy-filter limit"));
        }
      },
      flush(controller) {
        pending += decoder.decode();
        if (pending.length > 1_048_576) {
          controller.error(new Error("MCP SSE event exceeded 1 MiB policy-filter limit"));
        } else if (pending) {
          controller.enqueue(encoder.encode(filterEvent(pending)));
        }
      },
    }));
    return new Response(stream, init);
  }
  return response;
}

export function createNodeMcpBinding(deps: {
  sessions: Pick<SessionService, "get">;
  credentials: CredentialLookup & McpOAuthRefreshStore;
  /** The configuration of the root or callable agent building these tools. */
  executingAgent?: AgentConfig;
  paperlessService?: PaperlessDocumentService;
  fetchImpl?: typeof fetch;
}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  return {
    async fetch(request: Request): Promise<Response> {
      const tenantId = request.headers.get("x-oma-tenant");
      const sessionId = request.headers.get("x-oma-session");
      const serverName = request.headers.get("x-oma-mcp-server");
      if (!tenantId || !sessionId || !serverName) {
        return new Response(
          '{"error":"missing x-oma-tenant / x-oma-session / x-oma-mcp-server header"}',
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }

      const session = await deps.sessions.get({ tenantId, sessionId }).catch(() => null);
      if (!session || session.archived_at) {
        return new Response('{"error":"forbidden"}', {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }

      const target = await resolveNodeProxyTarget(
        tenantId, session, serverName, deps.credentials, deps.executingAgent,
      );
      if (!target) {
        return new Response('{"error":"forbidden"}', {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }

      const upstreamHeaders = new Headers(request.headers);
      upstreamHeaders.delete("x-oma-tenant");
      upstreamHeaders.delete("x-oma-session");
      upstreamHeaders.delete("x-oma-mcp-server");
      upstreamHeaders.delete("x-oma-mcp-proxy-route");
      for (const [name, value] of Object.entries(target.upstreamHeaders)) {
        upstreamHeaders.set(name, value);
      }

      const body = ["GET", "HEAD"].includes(request.method) ? undefined : await request.arrayBuffer();
      let rpcRequest: { id?: unknown; method?: string; params?: { name?: string } } | null = null;
      if (body && (request.headers.get("content-type") ?? "").includes("application/json")) {
        try {
          rpcRequest = JSON.parse(new TextDecoder().decode(body));
        } catch {
          // Preserve upstream handling for malformed or non-JSON MCP payloads.
        }
      }
      if (
        rpcRequest?.method === "tools/call"
        && typeof rpcRequest.params?.name === "string"
        && !isToolAllowed(target, rpcRequest.params.name)
      ) {
        return jsonRpcError(rpcRequest.id, `MCP tool "${rpcRequest.params.name}" is not allowed by agent policy`);
      }

      const upstreamUrl = request.headers.get("x-oma-mcp-proxy-route") === "1"
        ? target.upstreamUrl
        : request.url;
      if (target.paperlessConnectionId) {
        const agent = deps.executingAgent ?? session.agent_snapshot;
        const principals: PaperlessPrincipal[] = [];
        for (const actor of [agent?.created_by, { type: session.created_by_type, id: session.created_by_id }]) {
          if (actor && (actor.type === "user" || actor.type === "api_key") && typeof actor.id === "string" && actor.id) {
            if (!principals.some((principal) => principal.type === actor.type && principal.id === actor.id))
              principals.push({ type: actor.type, id: actor.id });
          } else return new Response('{"error":"forbidden"}', { status: 403, headers: { "content-type": "application/json" } });
        }
        if (!deps.paperlessService) return new Response('{"error":"Paperless MCP unavailable"}', { status: 503, headers: { "content-type": "application/json" } });
        const response = await handlePaperlessMcpRequest({ request: new Request(upstreamUrl, {
          method: request.method, headers: upstreamHeaders, body,
        }), tenantId, connectionId: target.paperlessConnectionId, principals, service: deps.paperlessService });
        return rpcRequest?.method === "tools/list" ? filterToolsListResponse(response, target) : response;
      }
      const isToolCall = rpcRequest?.method === "tools/call";
      const toolName = rpcRequest?.params?.name ?? "unknown";
      const mcpMethod = rpcRequest?.method ?? "unknown";
      const startedAt = Date.now();
      const endpoint = describeMcpEndpoint(upstreamUrl);
      const logContext = {
        tenant_id: tenantId,
        session_id: sessionId,
        mcp_server_name: serverName,
        mcp_method: mcpMethod,
        mcp_tool_name: isToolCall ? toolName : undefined,
        mcp_auth_source: target.authSource,
        mcp_auth_type: target.authType,
        mcp_credential_id: target.credentialId,
        mcp_vault_id: target.vaultId,
        mcp_injected_header_names: describeMcpHeaderNames(target.upstreamHeaders),
        ...endpoint,
      };
      log({ op: "mcp.proxy.upstream_request", ...logContext }, "MCP proxy upstream request started");
      let response: Response;
      try {
        const fetcher = target.refreshOAuth && target.vaultId && target.credentialId
          ? withMcpOAuthRefresh(fetchImpl, deps.credentials, {
              tenantId, vaultId: target.vaultId, credentialId: target.credentialId, url: target.upstreamUrl,
            })
          : fetchImpl;
        response = await fetcher(upstreamUrl, {
          method: request.method,
          headers: upstreamHeaders,
          body,
          redirect: "manual",
        });
      } catch (error) {
        logWarn({
          op: "mcp.proxy.upstream_error",
          ...logContext,
          elapsed_ms: Date.now() - startedAt,
          ...describeMcpError(error),
        }, "MCP proxy upstream request failed");
        throw error;
      }
      log({
        op: "mcp.proxy.upstream_response",
        ...logContext,
        mcp_status: response.status,
        elapsed_ms: Date.now() - startedAt,
      }, "MCP proxy upstream response received");
      return rpcRequest?.method === "tools/list"
        ? filterToolsListResponse(response, target)
        : response;
    },
  };
}
