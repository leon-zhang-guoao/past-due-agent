/**
 * Featured public MCP servers. Workspace/private custom servers live in the
 * server-backed /v1/mcp-registry directory only after explicit registration.
 * Users can still configure an unregistered custom URL on one Agent.
 * OAuth discovery is handled via .well-known/oauth-protected-resource.
 *
 * CLI-only tools are NOT here — they don't support MCP OAuth discovery or
 * Dynamic Client Registration. Users add CLI tokens manually
 * via the "Add secret" flow.
 *
 * Icon strategy: Google's favicon service. Per-domain `/favicon.ico` is
 * unreliable — many sites serve nothing at the apex (Intercom, Notion at
 * one point) or 30x to a CDN that breaks <img> requests. Google's
 * `s2/favicons` follows redirects, normalizes formats, and has edge
 * caching. One URL pattern, no per-brand guess work.
 */

export interface McpRegistryEntry {
  id: string;
  name: string;
  url: string;
  type?: "http" | "sse";
  icon?: string;
  default_auth?: "oauth" | "bearer";
  allowed_tools?: string[];
  denied_tools?: string[];
  /** Business-facing catalog metadata. Describes typical scope, not live access. */
  business?: {
    system: string;
    category: string;
    description: string;
    data: string[];
  };
}

function favicon(domain: string): string {
  return `https://www.google.com/s2/favicons?domain=${domain}&sz=64`;
}

export const MCP_REGISTRY: McpRegistryEntry[] = [
  { id: "airtable", name: "Airtable", url: "https://mcp.airtable.com/mcp", icon: favicon("airtable.com"), business: { system: "Airtable", category: "Tables & records", description: "Work with information organized in Airtable bases.", data: ["Bases", "Tables", "Records"] } },
  { id: "amplitude", name: "Amplitude", url: "https://mcp.amplitude.com/mcp", icon: favicon("amplitude.com"), business: { system: "Amplitude", category: "Product analytics", description: "Explore product usage and analytics information.", data: ["Events", "Charts", "Segments"] } },
  // { id: "apollo", name: "Apollo.io", url: "https://mcp.apollo.io/mcp", icon: favicon("apollo.io") },
  //   ↑ disabled: OAuth flow itself works (302 + DCR fine) but the callback
  //     hits an Invalid-OAuth-state on KV lookup, because CF Workers KV is
  //     eventually consistent and Apollo's redirect is faster (<1s) than KV
  //     put→get propagation on cross-POP reads. Re-enable once /v1/oauth/*
  //     migrates state from KV to JWT-encoded (self-contained, no roundtrip)
  //     or to a strongly-consistent store (D1 / Durable Object).
  { id: "asana", name: "Asana", url: "https://mcp.asana.com/v2/mcp", icon: favicon("asana.com"), business: { system: "Asana", category: "Projects & tasks", description: "Use project and task information from Asana.", data: ["Projects", "Tasks", "Teams"] } },
  // { id: "atlassian", name: "Atlassian Rovo", url: "https://mcp.atlassian.com/v1/mcp", icon: favicon("atlassian.com") },
  //   ↑ disabled: vendor publishes no PRM at standard well-known paths; OAuth discovery 404s.
  //     SSE endpoint /v1/sse 401s, suggesting a non-discoverable auth scheme.
  //     Re-enable once Atlassian ships RFC 9728 PRM or we add a hard-coded ASM fallback like GitHub's.
  // { id: "clickup", name: "ClickUp", url: "https://mcp.clickup.com/mcp", icon: favicon("clickup.com") },
  //   ↑ disabled: mcp.clickup.com runs a SEPARATE OAuth client namespace from
  //     ClickUp's standard app.clickup.com — client_ids minted via the public
  //     dev console (app.clickup.com/settings/team/<id>/apps) are rejected at
  //     mcp.clickup.com/oauth/authorize with 401 invalid_client. The MCP
  //     namespace only accepts client_ids issued via their DCR endpoint, which
  //     is allowlist-gated (same gate as Feishu/Lark). Re-enable after
  //     getting openma allowlisted in ClickUp's MCP partner program.
  // { id: "feishu", name: "Feishu (飞书)", url: "https://mcp.feishu.cn/mcp", icon: favicon("feishu.cn") },
  //   ↑ disabled: requires Feishu Partner allowlist for a https redirect URI; DCR returns
  //     invalid_redirect_uri for app.openma.dev. Re-enable after registering openma.dev as
  //     Feishu partner OR pushing FEISHU_OAUTH_CLIENT_ID/SECRET from a manually-registered App.
  { id: "github", name: "GitHub", url: "https://api.githubcopilot.com/mcp/", icon: favicon("github.com"), business: { system: "GitHub", category: "Software development", description: "Use repository and development work information.", data: ["Repositories", "Issues", "Pull requests"] } },
  // { id: "intercom", name: "Intercom", url: "https://mcp.intercom.com/mcp", icon: favicon("intercom.com") },
  //   ↑ disabled: same as Atlassian — no PRM published, OAuth discovery 404s.
  // { id: "lark", name: "Lark", url: "https://mcp.larksuite.com/mcp", icon: favicon("larksuite.com") },
  //   ↑ disabled: same Partner-allowlist gate as Feishu (international counterpart, same vendor).
  { id: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", icon: favicon("linear.app"), business: { system: "Linear", category: "Projects & tasks", description: "Use product planning and issue tracking information.", data: ["Issues", "Projects", "Teams"] } },
  { id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", icon: favicon("notion.so"), business: { system: "Notion", category: "Knowledge & documents", description: "Use workspace pages and structured knowledge.", data: ["Pages", "Databases", "Documents"] } },
  { id: "sentry", name: "Sentry", url: "https://mcp.sentry.dev/mcp", icon: favicon("sentry.io"), business: { system: "Sentry", category: "Software development", description: "Investigate application errors and performance information.", data: ["Issues", "Events", "Projects"] } },
  { id: "slack", name: "Slack", url: "https://mcp.slack.com/mcp", icon: favicon("slack.com"), business: { system: "Slack", category: "Communication", description: "Use conversations and shared workspace context.", data: ["Channels", "Messages", "Threads"] } },
];
