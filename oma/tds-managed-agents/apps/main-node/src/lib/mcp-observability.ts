/**
 * Safe, structured fields for MCP connection diagnostics.
 *
 * Credentials are deliberately represented only by header *names*. Do not add
 * header values, request bodies, query strings, or raw URLs to these helpers:
 * they can carry secrets.
 */
export function describeMcpEndpoint(rawUrl: string): Record<string, string | boolean> {
  try {
    const url = new URL(rawUrl);
    return {
      mcp_scheme: url.protocol.replace(/:$/, ""),
      mcp_host: url.host,
      mcp_path: url.pathname || "/",
      mcp_query_present: url.search.length > 0,
    };
  } catch {
    return { mcp_url_valid: false };
  }
}

export function describeMcpHeaderNames(
  headers: HeadersInit | Record<string, string> | undefined,
): string[] {
  if (!headers) return [];
  try {
    return [...new Headers(headers).keys()]
      .map((name) => name.toLowerCase())
      .sort();
  } catch {
    return [];
  }
}

export function describeMcpError(error: unknown): Record<string, string> {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  return {
    mcp_error_name: name,
    // Do not emit an arbitrary URL/query string that an upstream might include
    // in its error. The endpoint's safe fields are logged separately.
    mcp_error_message: message
      .replace(/https?:\/\/[^\s)]+/gi, "[url redacted]")
      .slice(0, 240),
  };
}
