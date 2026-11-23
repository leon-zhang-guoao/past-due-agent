/**
 * MCP server probe and tool listing routes.
 *
 * Allows testing MCP server connectivity and listing available tools
 * before saving an agent configuration.
 */
import { Hono } from "hono";
import { createMCPClient } from "@ai-sdk/mcp";
import { log, logWarn } from "@open-managed-agents/shared";
import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import type { AuthActor } from "@open-managed-agents/auth";
import {
  canonicalizeMcpServerUrl,
  chooseBestMcpCredentialCandidate,
  listTenantMcpCredentialCandidates,
  resolveMcpRequestHeadersFromCredential,
  type McpCredentialCandidate,
} from "../lib/mcp-credentials.js";
import { resolveMcpTransportType } from "../lib/mcp-transport.js";
import { withMcpOAuthRefresh } from "../lib/mcp-oauth-refresh.js";
import {
  describeMcpEndpoint,
  describeMcpError,
  describeMcpHeaderNames,
} from "../lib/mcp-observability.js";

export interface McpRoutesDeps {
  credentialService: CredentialService;
  vaultService: VaultService;
  /** null means an admin/owner, otherwise only these Vault IDs are visible. */
  allowedVaultIds?: (input: { tenantId: string; actor?: AuthActor }) => Promise<string[] | null>;
}

interface McpRouteVars {
  tenant_id?: string;
  tenantId?: string;
  auth_actor?: AuthActor;
}

interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

interface ProbeResult {
  ok: boolean;
  message?: string;
  tools?: McpTool[];
  suggested_transport?: "http" | "sse";
  auth?: {
    source: "none" | "direct_token" | "explicit_credential" | "auto_discovery";
    selected_credential?: McpCredentialCandidate;
    candidate_credentials?: McpCredentialCandidate[];
  };
}

type ProbeAuthSource = "none" | "direct_token" | "explicit_credential" | "auto_discovery";

// MCP SDK currently advertises a single latest protocol version. Some servers
// reject it rather than negotiating down, so retry only when the server tells
// us exactly which protocol versions it accepts.
const MCP_SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

function compatibleMcpProtocolVersion(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const supported = message.match(/Supported versions?:\s*(\d{4}-\d{2}-\d{2}(?:\s*,\s*\d{4}-\d{2}-\d{2})*)/i)?.[1];
  if (!supported) return undefined;
  const versions = new Set(supported.split(",").map((version) => version.trim()));
  return MCP_SUPPORTED_PROTOCOL_VERSIONS.find((version) => versions.has(version));
}

function fetchWithMcpProtocolVersion(fetcher: typeof fetch, version: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.set("MCP-Protocol-Version", version);
    let body = init?.body;
    if (typeof body === "string") {
      try {
        const message: unknown = JSON.parse(body);
        if (message && typeof message === "object" && (message as { method?: unknown }).method === "initialize") {
          body = JSON.stringify({
            ...(message as Record<string, unknown>),
            params: {
              ...((message as { params?: Record<string, unknown> }).params ?? {}),
              protocolVersion: version,
            },
          });
        }
      } catch {
        // Keep non-JSON request bodies unchanged; only the protocol header applies.
      }
    }
    return fetcher(input, { ...init, headers, body });
  };
}

function looksLikeCanonicalMcpPath(rawUrl: string): boolean {
  try {
    const path = new URL(rawUrl).pathname.replace(/\/+$/, "");
    return path === "/mcp";
  } catch {
    return false;
  }
}

/**
 * Probe an MCP server: connect, call tools/list, return tool names.
 * Supports optional bearer token for authenticated MCP servers.
 */
export async function probeMcpServer(
  url: string,
  serverType: string | undefined,
  requestHeaders?: Record<string, string>,
  diagnostics?: { tenantId?: string; authSource?: ProbeAuthSource },
  fetcher: typeof fetch = fetch,
): Promise<ProbeResult> {
  const transportType = resolveMcpTransportType(serverType);
  if (!transportType) {
    return {
      ok: false,
      message: `Unsupported MCP server type: ${serverType ?? "(missing)"}`,
    };
  }
  const startedAt = Date.now();
  const endpoint = describeMcpEndpoint(url);
  const configuredHeaderNames = describeMcpHeaderNames(requestHeaders);
  log({
    op: "mcp.probe.start",
    tenant_id: diagnostics?.tenantId,
    mcp_transport: transportType,
    mcp_auth_source: diagnostics?.authSource ?? "none",
    mcp_configured_header_names: configuredHeaderNames,
    ...endpoint,
  }, "MCP probe started");
  try {
    let upstreamRequestCount = 0;
    const fetchWithTimeout: typeof fetch = (input, init) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      const headers = new Headers(init?.headers ?? {});
      for (const [name, value] of Object.entries(requestHeaders ?? {})) {
        headers.set(name, value);
      }
      let protocolVersion = headers.get("MCP-Protocol-Version") ?? undefined;
      if (typeof init?.body === "string") {
        try {
          const body: unknown = JSON.parse(init.body);
          if (body && typeof body === "object") {
            const bodyVersion = (body as { params?: { protocolVersion?: unknown } }).params?.protocolVersion;
            if (typeof bodyVersion === "string") protocolVersion ??= bodyVersion;
          }
        } catch {
          // Not every MCP transport request has a JSON body.
        }
      }
      const attempt = ++upstreamRequestCount;
      const requestStartedAt = Date.now();
      log({
        op: "mcp.probe.upstream_request",
        tenant_id: diagnostics?.tenantId,
        mcp_transport: transportType,
        mcp_attempt: attempt,
        mcp_protocol_version: protocolVersion,
        mcp_outbound_header_names: describeMcpHeaderNames(headers),
        ...endpoint,
      }, "MCP probe upstream request started");
      return fetcher(input, {
        ...init,
        headers,
        signal: controller.signal,
      }).then((response) => {
        log({
          op: "mcp.probe.upstream_response",
          tenant_id: diagnostics?.tenantId,
          mcp_transport: transportType,
          mcp_attempt: attempt,
          mcp_status: response.status,
          elapsed_ms: Date.now() - requestStartedAt,
          ...endpoint,
        }, "MCP probe upstream response received");
        return response;
      }).catch((error) => {
        logWarn({
          op: "mcp.probe.upstream_error",
          tenant_id: diagnostics?.tenantId,
          mcp_transport: transportType,
          mcp_attempt: attempt,
          elapsed_ms: Date.now() - requestStartedAt,
          ...endpoint,
          ...describeMcpError(error),
        }, "MCP probe upstream request failed");
        throw error;
      }).finally(() => clearTimeout(timeout));
    };

    const createClient = (fetcher: typeof fetch) => createMCPClient({
      transport: { type: transportType, url, headers: requestHeaders, fetch: fetcher },
      name: "oma-mcp-probe",
    });
    const listTools = async (fetcher: typeof fetch) => {
      const client = await createClient(fetcher);
      try {
        return await client.listTools();
      } finally {
        await client.close().catch(() => undefined);
      }
    };
    let result: Awaited<ReturnType<Awaited<ReturnType<typeof createMCPClient>>["listTools"]>>;
    try {
      result = await listTools(fetchWithTimeout);
    } catch (error) {
      const version = compatibleMcpProtocolVersion(error);
      if (!version) throw error;
      log({
        op: "mcp.probe.protocol_fallback",
        tenant_id: diagnostics?.tenantId,
        mcp_transport: transportType,
        mcp_protocol_version: version,
        ...endpoint,
      }, "Retrying MCP probe with a server-supported protocol version");
      result = await listTools(fetchWithMcpProtocolVersion(fetchWithTimeout, version));
    }
    const tools = result.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    log({
      op: "mcp.probe.success",
      tenant_id: diagnostics?.tenantId,
      mcp_transport: transportType,
      mcp_tool_count: tools.length,
      elapsed_ms: Date.now() - startedAt,
      ...endpoint,
    }, "MCP probe completed successfully");
    return {
      ok: true,
      message: tools.length > 0
        ? `Connected successfully. Found ${tools.length} tool(s).`
        : "Connected successfully (no tools returned).",
      tools,
    };
  } catch (err) {
    logWarn({
      op: "mcp.probe.failed",
      tenant_id: diagnostics?.tenantId,
      mcp_transport: transportType,
      elapsed_ms: Date.now() - startedAt,
      ...endpoint,
      ...describeMcpError(err),
    }, "MCP probe failed");
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    if (lower.includes("401") || lower.includes("403") || lower.includes("unauthorized")) {
      if (requestHeaders) {
        return {
          ok: false,
          message:
            "Authentication failed: the selected credential was sent, but the MCP server rejected it (HTTP 401/403). Refresh or replace the token, and verify it was issued for this MCP server/runtime.",
        };
      }
      return {
        ok: false,
        message: "Authentication required (HTTP 401). Add a credential in Vaults for this MCP server URL.",
      };
    }
    if (transportType === "sse" && lower.includes("404") && looksLikeCanonicalMcpPath(url)) {
      return {
        ok: false,
        message:
          "Connection failed: SSE endpoint returned 404. This URL looks like a Streamable HTTP MCP endpoint. Try transport type 'http' for /mcp URLs, or provide the server's real /sse endpoint.",
        suggested_transport: "http",
      };
    }
    if (msg.includes("aborted")) {
      return { ok: false, message: "Connection timed out (10s)" };
    }
    return { ok: false, message: `Connection failed: ${msg.slice(0, 120)}` };
  }
}

export function buildMcpRoutes(deps: McpRoutesDeps) {
  const app = new Hono<{ Variables: McpRouteVars }>();
  const { credentialService } = deps;
  const allowedVaultIds = async (c: { get: (key: "tenant_id" | "tenantId" | "auth_actor") => string | AuthActor | undefined }, tenantId: string) =>
    deps.allowedVaultIds?.({ tenantId, actor: c.get("auth_actor") as AuthActor | undefined }) ?? null;

  /**
   * POST /v1/mcp/probe
   *
   * Test MCP server connectivity and list available tools.
   *
   * Body:
   *   - url: string (required) - MCP server URL
   *   - token?: string - Direct bearer token for testing
   *   - vault_id?: string - Vault ID to look up credential
   *   - credential_id?: string - Credential ID within the vault
   *
   * If vault_id + credential_id are provided, looks up the token from vault.
   * If token is provided directly, uses that.
   * If neither, attempts unauthenticated probe.
   */
  app.post("/probe", async (c) => {
    const tenantId = c.get("tenant_id") ?? c.get("tenantId");
    const body = await c.req.json<{
      url: string;
      type?: string;
      token?: string;
      vault_id?: string;
      credential_id?: string;
    }>();

    if (!body.url) {
      return c.json({ ok: false, message: "url is required" }, 400);
    }

    let requestHeaders: Record<string, string> | undefined;
    let authSource: ProbeAuthSource = "none";
    let selectedCredential: McpCredentialCandidate | undefined;
    let candidates: McpCredentialCandidate[] = [];
    const permittedVaults = await allowedVaultIds(c, tenantId ?? "");

    // Priority: direct token > vault credential
    if (body.token) {
      requestHeaders = { authorization: `Bearer ${body.token}` };
      authSource = "direct_token";
    } else if (body.vault_id && body.credential_id) {
      if (!tenantId) {
        return c.json({ ok: false, message: "Unauthorized: tenant context missing" }, 401);
      }
      try {
        if (permittedVaults && !permittedVaults.includes(body.vault_id)) return c.json({ ok: false, message: "This principal is not permitted to use this Vault" }, 403);
        const cred = await credentialService.get({
          tenantId,
          vaultId: body.vault_id,
          credentialId: body.credential_id,
        });
        if (!cred) {
          return c.json({ ok: false, message: "Credential not found" }, 404);
        }
        const auth = cred.auth;
        requestHeaders = resolveMcpRequestHeadersFromCredential(cred);
        candidates = await listTenantMcpCredentialCandidates(tenantId, body.url, deps, permittedVaults ?? undefined);
        selectedCredential =
          candidates.find(
            (candidate) =>
              candidate.vault_id === body.vault_id &&
              candidate.credential_id === body.credential_id,
          ) ??
          (requestHeaders
            ? {
                vault_id: body.vault_id,
                credential_id: body.credential_id,
                display_name: (cred as { display_name?: string }).display_name ?? "Selected credential",
                auth_type: auth.type,
                mcp_server_url: auth.mcp_server_url ?? null,
                created_at: (cred as { created_at?: string | number | null }).created_at ?? null,
                updated_at: (cred as { updated_at?: string | number | null }).updated_at ?? null,
              }
            : undefined);
        authSource = "explicit_credential";
      } catch (err) {
        return c.json({
          ok: false,
          message: `Failed to fetch credential: ${err instanceof Error ? err.message : String(err)}`,
        }, 500);
      }
    } else {
      if (!tenantId) {
        return c.json({ ok: false, message: "Unauthorized: tenant context missing" }, 401);
      }
      try {
        candidates = await listTenantMcpCredentialCandidates(tenantId, body.url, deps, permittedVaults ?? undefined);
        selectedCredential = chooseBestMcpCredentialCandidate(candidates);
        if (selectedCredential) {
          const cred = await credentialService.get({
            tenantId,
            vaultId: selectedCredential.vault_id,
            credentialId: selectedCredential.credential_id,
          });
          requestHeaders = cred ? resolveMcpRequestHeadersFromCredential(cred) : undefined;
          authSource = requestHeaders ? "auto_discovery" : "none";
        }
      } catch (err) {
        return c.json({
          ok: false,
          message: `Failed to auto-discover credential: ${err instanceof Error ? err.message : String(err)}`,
        }, 500);
      }
    }

    log({
      op: "mcp.probe.credential_resolved",
      tenant_id: tenantId,
      mcp_auth_source: authSource,
      mcp_credential_id: selectedCredential?.credential_id,
      mcp_vault_id: selectedCredential?.vault_id,
      mcp_auth_type: selectedCredential?.auth_type,
      mcp_candidate_count: candidates.length,
      mcp_configured_header_names: describeMcpHeaderNames(requestHeaders),
      ...describeMcpEndpoint(body.url),
    }, "MCP probe credential resolution completed");
    const fetcher = tenantId && resolveMcpTransportType(body.type) === "http" &&
        selectedCredential?.auth_type === "mcp_oauth" &&
        selectedCredential.mcp_server_url &&
        canonicalizeMcpServerUrl(selectedCredential.mcp_server_url) === canonicalizeMcpServerUrl(body.url)
      ? withMcpOAuthRefresh(fetch, credentialService, {
          tenantId, vaultId: selectedCredential.vault_id,
          credentialId: selectedCredential.credential_id, url: body.url,
        })
      : fetch;
    const result = await probeMcpServer(body.url, body.type, requestHeaders, {
      tenantId,
      authSource,
    }, fetcher);
    result.auth = {
      source: authSource,
      selected_credential: selectedCredential,
      candidate_credentials: candidates,
    };
    return c.json(result);
  });

  app.get("/credentials/match", async (c) => {
    const tenantId = c.get("tenant_id") ?? c.get("tenantId");
    const url = c.req.query("url");
    if (!tenantId) {
      return c.json({ data: [], selected_credential: null, message: "Unauthorized: tenant context missing" }, 401);
    }
    if (!url) {
      return c.json({ data: [], selected_credential: null, message: "url is required" }, 400);
    }
    try {
      const permittedVaults = await allowedVaultIds(c, tenantId);
      const candidates = await listTenantMcpCredentialCandidates(tenantId, url, deps, permittedVaults ?? undefined);
      return c.json({
        data: candidates,
        selected_credential: chooseBestMcpCredentialCandidate(candidates) ?? null,
      });
    } catch (err) {
      return c.json(
        {
          data: [],
          selected_credential: null,
          message: `Failed to match credentials: ${err instanceof Error ? err.message : String(err)}`,
        },
        500,
      );
    }
  });

  return app;
}
