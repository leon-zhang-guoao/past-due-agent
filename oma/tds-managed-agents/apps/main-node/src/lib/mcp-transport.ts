export type McpTransportType = "http" | "sse";

export function resolveMcpTransportType(
  type: string | undefined,
): McpTransportType | null {
  switch ((type ?? "http").toLowerCase()) {
    case "http":
    case "url":
    case "stdio":
    case "stdio_proxy":
      return "http";
    case "sse":
      return "sse";
    default:
      return null;
  }
}
