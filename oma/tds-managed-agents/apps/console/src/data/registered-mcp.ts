export interface RegisteredMcpConnection {
  id: string;
  name: string;
  url: string;
  type: "http" | "sse";
  description: string;
  systems: string[];
  data: string[];
  visibility: "workspace" | "private";
  owner_type: "user" | "api_key";
  owner_id: string;
}

export const METABASE_CONNECTION = {
  name: "Metabase",
  type: "http",
  description: "Browse and query analytics data and manage authorized Metabase content.",
  systems: ["Metabase"],
  data: ["Questions", "Metrics", "Dashboards"],
} as const;

export const METABASE_READ_TOOLS = [
  "browse_collection", "browse_data", "execute_query", "get_content",
  "get_parameter_values", "glossary", "learn", "run_saved_question", "search",
];

export interface RegisteredMcpResponse {
  data: RegisteredMcpConnection[];
}

export function sameMcpUrl(left: string, right: string): boolean {
  try { return new URL(left).toString() === new URL(right).toString(); }
  catch { return left === right; }
}

export function isManagedPaperlessMcpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" && url.hostname === "paperless.oma.internal" &&
      !url.port && !url.username && !url.password && !url.search && !url.hash &&
      /^\/[a-zA-Z0-9_-]{1,120}\/mcp\/?$/.test(url.pathname);
  } catch { return false; }
}
