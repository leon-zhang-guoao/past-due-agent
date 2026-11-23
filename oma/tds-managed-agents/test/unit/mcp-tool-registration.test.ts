import { describe, expect, it } from "vitest";
import { resolveRuntimeMcpTransportType } from "../../apps/agent/src/harness/tools";

describe("resolveRuntimeMcpTransportType", () => {
  it("uses SSE for explicitly configured SSE servers", () => {
    expect(resolveRuntimeMcpTransportType({ type: "sse" })).toBe("sse");
  });

  it("keeps http-style and stdio-backed servers on HTTP transport", () => {
    expect(resolveRuntimeMcpTransportType({ type: "http" })).toBe("http");
    expect(resolveRuntimeMcpTransportType({ type: "url" })).toBe("http");
    expect(resolveRuntimeMcpTransportType({ type: "stdio" })).toBe("http");
    expect(resolveRuntimeMcpTransportType({ type: "stdio_proxy" })).toBe("http");
  });
});
