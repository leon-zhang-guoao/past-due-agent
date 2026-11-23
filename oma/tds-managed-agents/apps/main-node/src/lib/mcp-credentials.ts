import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import type { CredentialConfig, CredentialAuth } from "@open-managed-agents/shared";

export interface McpCredentialCandidate {
  vault_id: string;
  credential_id: string;
  display_name: string;
  auth_type: string;
  mcp_server_url: string | null;
  created_at: string | number | null;
  updated_at: string | number | null;
}

export function canonicalizeMcpServerUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin}${pathname}`;
  } catch {
    return null;
  }
}

export function credentialUpdatedAtMs(cred: {
  updated_at?: string | number | null;
  created_at?: string | number | null;
}): number {
  const tsRaw = cred.updated_at ?? cred.created_at ?? 0;
  return typeof tsRaw === "number" ? tsRaw : Date.parse(String(tsRaw)) || 0;
}

export function extractBearerTokenFromCredential(
  cred: { auth?: CredentialConfig["auth"] | CredentialAuth },
): string | undefined {
  const auth = cred.auth;
  if (!auth) return undefined;
  if (auth.type === "static_bearer" && "token" in auth && auth.token) return auth.token;
  if (auth.type === "mcp_oauth" && "access_token" in auth && auth.access_token) {
    return auth.access_token;
  }
  return undefined;
}

/**
 * Resolve the credential's exact outbound MCP request headers. This is the
 * sole credential-to-request translation point for the Node runtime: probe,
 * proxy, and future callers must use it instead of assuming Bearer auth.
 *
 * Existing bearer and OAuth credentials stay byte-for-byte compatible. The
 * static_headers profile is additive and intentionally never overwrites
 * protocol/transport headers (including Authorization).
 */
export function resolveMcpRequestHeadersFromCredential(
  cred: { auth?: CredentialConfig["auth"] | CredentialAuth },
): Record<string, string> | undefined {
  const auth = cred.auth;
  if (!auth) return undefined;
  const bearer = extractBearerTokenFromCredential(cred);
  if (bearer) return { authorization: `Bearer ${bearer}` };
  if (auth.type !== "static_headers") {
    return undefined;
  }

  const headers: Record<string, string> = {};
  const configuredHeaders = [...(auth.headers ?? []), ...(auth.public_headers ?? [])];
  if (configuredHeaders.length === 0) return undefined;
  for (const entry of configuredHeaders) {
    const name = entry?.name?.toLowerCase();
    if (
      !name ||
      !HEADER_NAME.test(entry.name) ||
      RESERVED_STATIC_HEADERS.has(name) ||
      name.startsWith("proxy-") ||
      typeof entry.value !== "string" ||
      entry.value.length === 0 ||
      /[\r\n]/.test(entry.value) ||
      name in headers
    ) {
      return undefined;
    }
    headers[name] = entry.value;
  }
  return headers;
}

export async function listTenantMcpCredentialCandidates(
  tenantId: string,
  mcpUrl: string,
  deps: {
    credentialService: CredentialService;
    vaultService: VaultService;
  },
  allowedVaultIds?: readonly string[],
): Promise<McpCredentialCandidate[]> {
  const targetUrl = canonicalizeMcpServerUrl(mcpUrl);
  if (!targetUrl) return [];

  const vaults = await deps.vaultService.list({ tenantId, includeArchived: false });
  const allowed = allowedVaultIds ? new Set(allowedVaultIds) : null;
  const vaultIds = vaults.map((vault) => vault.id).filter((id) => !allowed || allowed.has(id));
  if (vaultIds.length === 0) return [];

  const grouped = await deps.credentialService.listByVaults({ tenantId, vaultIds });
  const matches: McpCredentialCandidate[] = [];

  for (const group of grouped) {
    for (const cred of group.credentials as Array<{
      id: string;
      display_name: string;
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
      if (!resolveMcpRequestHeadersFromCredential(cred)) continue;
      matches.push({
        vault_id: group.vault_id,
        credential_id: cred.id,
        display_name: cred.display_name,
        auth_type: cred.auth?.type ?? "unknown",
        mcp_server_url: cred.auth?.mcp_server_url ?? null,
        created_at: cred.created_at ?? null,
        updated_at: cred.updated_at ?? null,
      });
    }
  }

  matches.sort((a, b) => credentialUpdatedAtMs(b) - credentialUpdatedAtMs(a));
  return matches;
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const RESERVED_STATIC_HEADERS = new Set([
  "authorization",
  "content-length",
  "connection",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export function chooseBestMcpCredentialCandidate(
  candidates: McpCredentialCandidate[],
): McpCredentialCandidate | undefined {
  return candidates[0];
}
