import type { CredentialService } from "@open-managed-agents/credentials-store";
import { refreshMcpOAuth, refreshMetadataOf } from "@open-managed-agents/vault-forward";
import { canonicalizeMcpServerUrl } from "./mcp-credentials.js";

export type McpOAuthRefreshStore = Pick<CredentialService, "getRawForRefresh" | "refreshAuthCAS" | "withRefreshLock">;
type CredentialTarget = {
  tenantId: string;
  vaultId: string;
  credentialId: string;
  url: string;
};

const pendingRefreshes = new WeakMap<McpOAuthRefreshStore, Map<string, Promise<string | undefined>>>();

async function refreshCredential(
  store: McpOAuthRefreshStore,
  target: CredentialTarget,
  staleToken: string,
  fetcher: typeof fetch,
): Promise<string | undefined> {
  const read = async () => {
    const current = await store.getRawForRefresh(target);
    const auth = current?.row.auth;
    if (!current || current.row.archived_at || auth?.type !== "mcp_oauth" ||
        canonicalizeMcpServerUrl(auth.mcp_server_url ?? "") !== canonicalizeMcpServerUrl(target.url)) {
      return undefined;
    }
    return current;
  };
  const current = await read();
  if (!current) return undefined;
  const auth = current.row.auth;
  if (auth.access_token !== staleToken) return auth.access_token;
  const metadata = refreshMetadataOf(auth);
  if (!metadata || !/^https?:\/\//i.test(metadata.tokenEndpoint)) return undefined;

  const tokens = await refreshMcpOAuth(metadata, (input, init) => fetcher(input, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }));
  if (tokens && typeof tokens.access_token === "string" && !/\s/.test(tokens.access_token)) {
    const expiresAt = Date.now() + (tokens.expires_in ?? NaN) * 1000;
    const updated = await store.refreshAuthCAS({
      ...target,
      expectedAuthCipher: current.authCipher,
      auth: {
        access_token: tokens.access_token,
        refresh_token: typeof tokens.refresh_token === "string" && tokens.refresh_token
          ? tokens.refresh_token
          : metadata.refreshToken,
        expires_at: Number.isFinite(expiresAt) && Math.abs(expiresAt) <= 8.64e15
          ? new Date(expiresAt).toISOString()
          : undefined,
      },
    });
    if (updated && !updated.archived_at) return updated.auth.access_token;
  }
  // A refresh in another process may have won the write or rotated the refresh token.
  const latestToken = (await read())?.row.auth.access_token;
  return latestToken !== staleToken ? latestToken : undefined;
}

function refreshOnce(
  store: McpOAuthRefreshStore,
  target: CredentialTarget,
  staleToken: string,
  fetcher: typeof fetch,
) {
  let pending = pendingRefreshes.get(store);
  if (!pending) {
    pending = new Map();
    pendingRefreshes.set(store, pending);
  }
  const key = JSON.stringify([
    target.tenantId, target.vaultId, target.credentialId, canonicalizeMcpServerUrl(target.url),
  ]);
  const existing = pending.get(key);
  if (existing) return existing;
  const refresh = store.withRefreshLock(target, () => refreshCredential(store, target, staleToken, fetcher))
    .catch(() => undefined)
    .finally(() => pending.delete(key));
  pending.set(key, refresh);
  return refresh;
}

/** Retry the rejected request once. Only replay buffered bodies sent to the configured MCP endpoint. */
export function withMcpOAuthRefresh(
  fetcher: typeof fetch,
  store: McpOAuthRefreshStore,
  target: CredentialTarget,
): typeof fetch {
  const endpoint = canonicalizeMcpServerUrl(target.url);
  let refreshedToken: string | undefined;
  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = request?.url ?? String(input);
    if (!endpoint || canonicalizeMcpServerUrl(url) !== endpoint ||
        request?.body || init?.body instanceof ReadableStream) {
      return fetcher(input, init);
    }
    const headers = new Headers(init?.headers ?? request?.headers);
    const token = refreshedToken ?? headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return fetcher(input, init);
    headers.set("authorization", `Bearer ${token}`);
    const response = await fetcher(input, { ...init, headers });
    if (response.redirected || (response.status !== 401 && response.status !== 403) ||
        /insufficient_scope/i.test(response.headers.get("www-authenticate") ?? "")) {
      return response;
    }
    const fresh = await refreshOnce(store, target, token, fetcher);
    if (!fresh || fresh === token) return response;
    refreshedToken = fresh;
    await response.body?.cancel().catch(() => undefined);
    const retryHeaders = new Headers(headers);
    retryHeaders.set("authorization", `Bearer ${fresh}`);
    return fetcher(input, { ...init, headers: retryHeaders });
  };
}
