import { Hono } from "hono";
import { probeMcpServer } from "./mcp.js";
import type { CredentialAuth } from "@open-managed-agents/shared";
import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { KvStore } from "@open-managed-agents/kv-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import type { AuthActor } from "@open-managed-agents/auth";

type OAuthEnvKey =
  | "GITHUB_OAUTH_CLIENT_ID"
  | "GITHUB_OAUTH_CLIENT_SECRET"
  | "FEISHU_OAUTH_CLIENT_ID"
  | "FEISHU_OAUTH_CLIENT_SECRET"
  | "LARK_OAUTH_CLIENT_ID"
  | "LARK_OAUTH_CLIENT_SECRET"
  | "ASANA_OAUTH_CLIENT_ID"
  | "ASANA_OAUTH_CLIENT_SECRET"
  | "CLICKUP_OAUTH_CLIENT_ID"
  | "CLICKUP_OAUTH_CLIENT_SECRET"
  | "SLACK_OAUTH_CLIENT_ID"
  | "SLACK_OAUTH_CLIENT_SECRET";

type OAuthEnv = Partial<Record<OAuthEnvKey, string>> & { PUBLIC_BASE_URL?: string };

export interface NodeOAuthRouteDeps {
  vaults: VaultService;
  credentials: CredentialService;
  kv: KvStore;
  env?: OAuthEnv;
  fetchImpl?: typeof fetch;
  authorizeVaultUpdate?: (input: { tenantId: string; actor?: AuthActor; vaultId: string }) => Promise<boolean>;
}

interface ProtectedResourceMeta {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
}

interface AuthServerMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  scopes_supported?: string[];
}

interface OAuthState {
  tenant_id: string;
  vault_id: string;
  credential_id?: string;
  mcp_server_url: string;
  code_verifier: string;
  client_id: string;
  client_secret?: string;
  token_endpoint: string;
  authorization_server: string;
  redirect_uri: string;
  resource_uri: string;
}

function randomString(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, length);
}

async function sha256Base64url(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", encoded);
  return Buffer.from(hash).toString("base64url");
}

function getBaseUrl(c: { req: { url: string } }, configuredBaseUrl?: string): string {
  if (configuredBaseUrl) return new URL(configuredBaseUrl).origin;
  const url = new URL(c.req.url);
  return `${url.protocol}//${url.host}`;
}

function getTenantId(c: { get(key: "tenant_id"): string | undefined }): string {
  return c.get("tenant_id") || "default";
}

async function discoverOAuthMeta(
  mcpServerUrl: string,
  fetcher: typeof fetch,
): Promise<{
  resource: ProtectedResourceMeta;
  authServer: AuthServerMeta;
}> {
  const url = new URL(mcpServerUrl);
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, "");

  const candidates: string[] = [];
  if (path) candidates.push(`${origin}/.well-known/oauth-protected-resource${path}`);
  candidates.push(`${origin}/.well-known/oauth-protected-resource`);

  let resource: ProtectedResourceMeta | null = null;
  let lastErr = "";
  for (const candidateUrl of candidates) {
    const res = await fetcher(candidateUrl);
    if (res.ok) {
      resource = (await res.json()) as ProtectedResourceMeta;
      break;
    }
    lastErr = `${candidateUrl}: ${res.status}`;
  }
  if (!resource) {
    throw new Error(`Failed to fetch Protected Resource Metadata (tried ${candidates.length}): ${lastErr}`);
  }
  if (!resource.authorization_servers?.length) {
    throw new Error("No authorization_servers in Protected Resource Metadata");
  }

  const authServerUrl = resource.authorization_servers[0];
  const asmIssuer = new URL(authServerUrl);
  const asmOrigin = asmIssuer.origin;
  const asmPath = asmIssuer.pathname.replace(/\/+$/, "");
  const asmCandidates: string[] = [];
  if (asmPath) {
    asmCandidates.push(`${asmOrigin}/.well-known/oauth-authorization-server${asmPath}`);
    asmCandidates.push(`${asmOrigin}/.well-known/openid-configuration${asmPath}`);
  }
  asmCandidates.push(`${asmOrigin}/.well-known/oauth-authorization-server`);
  asmCandidates.push(`${asmOrigin}/.well-known/openid-configuration`);
  asmCandidates.push(`${authServerUrl}/.well-known/oauth-authorization-server`);

  let authServer: AuthServerMeta | null = null;
  let asmLastErr = "";
  for (const candidateUrl of asmCandidates) {
    const res = await fetcher(candidateUrl);
    if (res.ok) {
      authServer = (await res.json()) as AuthServerMeta;
      break;
    }
    asmLastErr = `${candidateUrl}: ${res.status}`;
  }

  if (!authServer && /^https:\/\/github\.com\/login\/oauth\/?$/.test(authServerUrl)) {
    authServer = {
      issuer: "https://github.com/login/oauth",
      authorization_endpoint: "https://github.com/login/oauth/authorize",
      token_endpoint: "https://github.com/login/oauth/access_token",
    };
  }

  if (!authServer) {
    throw new Error(`Failed to fetch Auth Server Metadata (tried ${asmCandidates.length}): ${asmLastErr}`);
  }
  if (!authServer.authorization_endpoint || !authServer.token_endpoint) {
    throw new Error("Auth Server Metadata missing authorization_endpoint or token_endpoint");
  }

  return { resource, authServer };
}

async function dynamicClientRegistration(
  registrationEndpoint: string,
  redirectUri: string,
  fetcher: typeof fetch,
): Promise<{ ok: true; client_id: string; client_secret?: string } | { ok: false; error: string }> {
  try {
    const res = await fetcher(registrationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Open Managed Agents",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return {
        ok: false,
        error: `Dynamic Client Registration failed with HTTP ${res.status}${body ? `: ${body.slice(0, 500)}` : ""}`,
      };
    }
    const data = (await res.json()) as { client_id: string; client_secret?: string };
    return { ok: true, client_id: data.client_id, client_secret: data.client_secret };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `Dynamic Client Registration failed: ${msg}` };
  }
}

function formatDcrFailureMessage(input: {
  mcpServerUrl: string;
  issuer: string;
  callbackUri: string;
  dcrError: string;
}): string {
  const hint = /invalid[_\s-]?redirect|redirect uri/i.test(input.dcrError)
    ? " This server appears to reject OMA's server callback URI. Codex Desktop can still authenticate because it uses a native-app loopback callback on 127.0.0.1; a browser-based OMA Console cannot create that local callback listener. Use a pre-registered OAuth client that allows the OMA callback URI, or use a static bearer credential / local helper flow."
    : "";
  return (
    `MCP server ${input.mcpServerUrl} advertises Dynamic Client Registration, but registration failed for callback ${input.callbackUri}. ` +
    `${input.dcrError}${hint} Issuer: ${input.issuer}.`
  );
}

function presetClientForIssuer(
  issuer: string,
  env: OAuthEnv,
): { clientId?: string; clientSecret?: string; error?: string } {
  const presets: Array<{
    pattern: RegExp;
    idKey: keyof OAuthEnv;
    secretKey: keyof OAuthEnv;
    label: string;
    setupUrl: string;
  }> = [
    {
      pattern: /^https:\/\/github\.com\/login\/oauth\/?$/,
      idKey: "GITHUB_OAUTH_CLIENT_ID",
      secretKey: "GITHUB_OAUTH_CLIENT_SECRET",
      label: "GitHub",
      setupUrl: "https://github.com/settings/developers",
    },
    {
      pattern: /^https:\/\/accounts\.feishu\.cn\//,
      idKey: "FEISHU_OAUTH_CLIENT_ID",
      secretKey: "FEISHU_OAUTH_CLIENT_SECRET",
      label: "Feishu",
      setupUrl: "https://open.feishu.cn",
    },
    {
      pattern: /^https:\/\/accounts\.larksuite\.com\//,
      idKey: "LARK_OAUTH_CLIENT_ID",
      secretKey: "LARK_OAUTH_CLIENT_SECRET",
      label: "Lark",
      setupUrl: "https://open.larksuite.com",
    },
    {
      pattern: /^https:\/\/app\.asana\.com\/?$/,
      idKey: "ASANA_OAUTH_CLIENT_ID",
      secretKey: "ASANA_OAUTH_CLIENT_SECRET",
      label: "Asana",
      setupUrl: "https://app.asana.com/0/my-apps",
    },
    {
      pattern: /^https:\/\/mcp\.clickup\.com\/?$/,
      idKey: "CLICKUP_OAUTH_CLIENT_ID",
      secretKey: "CLICKUP_OAUTH_CLIENT_SECRET",
      label: "ClickUp",
      setupUrl: "https://app.clickup.com/settings/apps",
    },
    {
      pattern: /^https:\/\/slack\.com\/?$/,
      idKey: "SLACK_OAUTH_CLIENT_ID",
      secretKey: "SLACK_OAUTH_CLIENT_SECRET",
      label: "Slack",
      setupUrl: "https://api.slack.com/apps",
    },
  ];

  const preset = presets.find((p) => p.pattern.test(issuer));
  if (!preset) return {};
  const clientId = env[preset.idKey];
  const clientSecret = env[preset.secretKey];
  if (clientId && clientSecret) return { clientId, clientSecret };
  return {
    error:
      `${preset.label} MCP OAuth requires a pre-registered OAuth App: visit ${preset.setupUrl}, ` +
      "create an app with redirect URL <OMA_BASE_URL>/v1/oauth/callback, then set " +
      `${String(preset.idKey)} + ${String(preset.secretKey)} on main-node.`,
  };
}

export function buildNodeOAuthRoutes(deps: NodeOAuthRouteDeps): Hono<{ Variables: { tenant_id?: string; auth_actor?: AuthActor } }> {
  const app = new Hono<{ Variables: { tenant_id?: string; auth_actor?: AuthActor } }>();
  const env = deps.env ?? process.env;
  const fetcher = deps.fetchImpl ?? fetch;

  app.get("/authorize", async (c) => {
    const mcpServerUrl = c.req.query("mcp_server_url");
    const vaultId = c.req.query("vault_id");
    const credentialId = c.req.query("credential_id");
    const clientRedirectUri = c.req.query("redirect_uri");

    if (!mcpServerUrl || !vaultId) {
      return c.json({ error: "mcp_server_url and vault_id are required" }, 400);
    }

    const tenantId = getTenantId(c);
    if (deps.authorizeVaultUpdate && !await deps.authorizeVaultUpdate({ tenantId, actor: c.get("auth_actor"), vaultId })) {
      return c.json({ error: "This principal is not permitted to update this Vault" }, 403);
    }
    const vault = await deps.vaults.get({ tenantId, vaultId });
    if (!vault) return c.json({ error: "Vault not found" }, 404);

    const baseUrl = getBaseUrl(c, env.PUBLIC_BASE_URL);
    const callbackUri = `${baseUrl}/v1/oauth/callback`;

    let meta: Awaited<ReturnType<typeof discoverOAuthMeta>>;
    try {
      meta = await discoverOAuthMeta(mcpServerUrl, fetcher);
    } catch (err) {
      return c.json({ error: `OAuth discovery failed: ${(err as Error).message}` }, 502);
    }

    const callerClientId = c.req.query("client_id");
    const callerClientSecret = c.req.query("client_secret");

    let clientId: string | null = callerClientId || null;
    let clientSecret: string | undefined = callerClientSecret || undefined;
    let dcrError: string | undefined;
    if (!clientId && meta.authServer.registration_endpoint) {
      const reg = await dynamicClientRegistration(
        meta.authServer.registration_endpoint,
        callbackUri,
        fetcher,
      );
      if (reg.ok) {
        clientId = reg.client_id;
        clientSecret = reg.client_secret;
      } else {
        dcrError = reg.error;
      }
    }

    if (!clientId) {
      const preset = presetClientForIssuer(meta.authServer.issuer, env);
      if (preset.error) return c.json({ error: preset.error }, 501);
      if (preset.clientId) {
        clientId = preset.clientId;
        clientSecret = preset.clientSecret;
      }
    }

    if (!clientId) {
      if (dcrError) {
        return c.json(
          {
            error: formatDcrFailureMessage({
              mcpServerUrl,
              issuer: meta.authServer.issuer,
              callbackUri,
              dcrError,
            }),
          },
          501,
        );
      }
      return c.json(
        {
          error: `MCP server ${mcpServerUrl} does not support Dynamic Client Registration and no preset client_id is configured for issuer ${meta.authServer.issuer}.`,
        },
        501,
      );
    }

    const codeVerifier = randomString(64);
    const codeChallenge = await sha256Base64url(codeVerifier);
    const state = randomString(32);

    const oauthState: OAuthState = {
      tenant_id: tenantId,
      vault_id: vaultId,
      credential_id: credentialId,
      mcp_server_url: mcpServerUrl,
      code_verifier: codeVerifier,
      client_id: clientId,
      client_secret: clientSecret,
      token_endpoint: meta.authServer.token_endpoint,
      authorization_server: meta.authServer.issuer,
      redirect_uri: clientRedirectUri || `${baseUrl}/`,
      resource_uri: meta.resource.resource,
    };

    await deps.kv.put(`oauth_state:${state}`, JSON.stringify(oauthState), {
      expirationTtl: 600,
    });

    const authUrl = new URL(meta.authServer.authorization_endpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", callbackUri);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("resource", meta.resource.resource);
    if (meta.resource.scopes_supported?.length) {
      authUrl.searchParams.set("scope", meta.resource.scopes_supported.join(" "));
    }

    return c.redirect(authUrl.toString());
  });

  app.get("/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const error = c.req.query("error");

    if (error) {
      const desc = c.req.query("error_description") || error;
      return c.html(
        `<html><body><h2>Authorization failed</h2><p>${desc}</p><script>window.close()</script></body></html>`,
        400,
      );
    }

    if (!code || !state) {
      return c.json({ error: "code and state are required" }, 400);
    }

    const stateKey = `oauth_state:${state}`;
    const stateData = await deps.kv.get(stateKey);
    if (!stateData) {
      return c.json({ error: "Invalid or expired OAuth state" }, 400);
    }

    const oauthState = JSON.parse(stateData) as OAuthState;
    if (deps.authorizeVaultUpdate && !await deps.authorizeVaultUpdate({
      tenantId: oauthState.tenant_id, actor: c.get("auth_actor"), vaultId: oauthState.vault_id,
    })) return c.json({ error: "This principal is not permitted to update this Vault" }, 403);
    const baseUrl = getBaseUrl(c, env.PUBLIC_BASE_URL);
    const tokenBody = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${baseUrl}/v1/oauth/callback`,
      client_id: oauthState.client_id,
      code_verifier: oauthState.code_verifier,
      resource: oauthState.resource_uri,
    });
    if (oauthState.client_secret) tokenBody.set("client_secret", oauthState.client_secret);

    const tokenRes = await fetcher(oauthState.token_endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: tokenBody.toString(),
    });

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text();
      await deps.kv.delete(stateKey);
      return c.html(
        `<html><body><h2>Token exchange failed</h2><p>${errBody}</p><script>window.close()</script></body></html>`,
        502,
      );
    }

    const tokens = (await tokenRes.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    const expiresAt = tokens.expires_in
      ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      : undefined;

    const mcpHost = new URL(oauthState.mcp_server_url).hostname;
    const serverName = mcpHost.replace(/^mcp\./, "").replace(/\.(com|app|dev|io)$/, "");

    const credAuth: CredentialAuth = {
      type: "mcp_oauth",
      mcp_server_url: oauthState.mcp_server_url,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      token_endpoint: oauthState.token_endpoint,
      client_id: oauthState.client_id,
      client_secret: oauthState.client_secret,
      expires_at: expiresAt,
      authorization_server: oauthState.authorization_server,
    };

    if (oauthState.credential_id) {
      await deps.credentials
        .update({
          tenantId: oauthState.tenant_id,
          vaultId: oauthState.vault_id,
          credentialId: oauthState.credential_id,
          auth: credAuth,
        })
        .catch(() => undefined);
    } else {
      await deps.credentials.create({
        tenantId: oauthState.tenant_id,
        vaultId: oauthState.vault_id,
        displayName: `${serverName} (OAuth)`,
        auth: credAuth,
      });
    }

    await deps.kv.delete(stateKey);

    const probeResult = await probeMcpServer(
      oauthState.mcp_server_url,
      "http",
      { Authorization: `Bearer ${tokens.access_token}` },
      undefined,
      fetcher,
    );

    const redirectUrl = new URL(oauthState.redirect_uri);
    redirectUrl.searchParams.set("oauth", "success");
    redirectUrl.searchParams.set("service", serverName);
    redirectUrl.searchParams.set("probe_ok", probeResult.ok ? "1" : "0");
    if (probeResult.message) redirectUrl.searchParams.set("probe_message", probeResult.message);

    return c.html(`
      <html><body>
      <p>Connected to ${serverName}. Closing...</p>
      <script>
        (function(){
          var msg = {
            type: "oauth_complete",
            service: ${JSON.stringify(serverName)},
            vault_id: ${JSON.stringify(oauthState.vault_id)},
            probe_ok: ${probeResult.ok ? "true" : "false"},
            probe_message: ${JSON.stringify(probeResult.message ?? null).replace(/</g, "\\u003c")}
          };
          var notified = false;
          try {
            if (window.opener && !window.opener.closed) {
              window.opener.postMessage(msg, "*");
              notified = true;
            }
          } catch (e) {}
          try {
            var bc = new BroadcastChannel("openma-oauth");
            bc.postMessage(msg);
            bc.close();
            notified = true;
          } catch (e) {}
          if (notified) {
            window.close();
          } else {
            window.location.href = ${JSON.stringify(redirectUrl.toString())};
          }
        })();
      </script>
      </body></html>
    `);
  });

  app.post("/refresh", async (c) => {
    const body = await c.req.json<{ vault_id: string; credential_id: string }>();
    if (!body.vault_id || !body.credential_id) {
      return c.json({ error: "vault_id and credential_id are required" }, 400);
    }

    const tenantId = getTenantId(c);
    if (deps.authorizeVaultUpdate && !await deps.authorizeVaultUpdate({ tenantId, actor: c.get("auth_actor"), vaultId: body.vault_id })) {
      return c.json({ error: "This principal is not permitted to update this Vault" }, 403);
    }
    const key = { tenantId, vaultId: body.vault_id, credentialId: body.credential_id };
    return deps.credentials.withRefreshLock(key, async () => {
      const cred = await deps.credentials.get(key);
      if (!cred || cred.archived_at) return c.json({ error: "Credential not found" }, 404);
      if (cred.auth.type !== "mcp_oauth") {
        return c.json({ error: "Credential is not mcp_oauth type" }, 400);
      }
      if (!cred.auth.refresh_token || !cred.auth.token_endpoint) {
        return c.json({ error: "No refresh_token or token_endpoint" }, 400);
      }

      const tokenBody = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: cred.auth.refresh_token,
        client_id: cred.auth.client_id || "open-managed-agents",
      });
      if (cred.auth.client_secret) tokenBody.set("client_secret", cred.auth.client_secret);

      const tokenRes = await fetcher(cred.auth.token_endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: tokenBody.toString(),
        signal: AbortSignal.timeout(10_000),
      });

      if (!tokenRes.ok) {
        return c.json({ error: "Token refresh failed", status: tokenRes.status }, 502);
      }

      const tokens = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
        expires_in?: number;
      };
      const expiresAt = tokens.expires_in
        ? new Date(Date.now() + tokens.expires_in * 1000).toISOString()
        : undefined;

      await deps.credentials.refreshAuth({
        ...key,
        auth: {
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token ?? cred.auth.refresh_token,
          expires_at: expiresAt,
        },
      });

      return c.json({
        access_token: tokens.access_token,
        expires_at: expiresAt,
      });
    });
  });

  return app;
}
