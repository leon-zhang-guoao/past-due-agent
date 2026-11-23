import { describe, expect, it } from "vitest";
import { resolveMcpTransportType } from "../../apps/main-node/src/lib/mcp-transport";

describe("resolveMcpTransportType", () => {
  it("maps remote http-style entries to http transport", () => {
    expect(resolveMcpTransportType(undefined)).toBe("http");
    expect(resolveMcpTransportType("http")).toBe("http");
    expect(resolveMcpTransportType("url")).toBe("http");
  });

  it("preserves explicit sse transport", () => {
    expect(resolveMcpTransportType("sse")).toBe("sse");
  });

  it("keeps stdio-compatible entries on http transport", () => {
    expect(resolveMcpTransportType("stdio")).toBe("http");
    expect(resolveMcpTransportType("stdio_proxy")).toBe("http");
  });

  it("rejects unsupported values", () => {
    expect(resolveMcpTransportType("wat")).toBeNull();
  });
});
