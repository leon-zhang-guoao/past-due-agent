import { describe, expect, it } from "vitest";

import { parseMcpCredentialJson, staticHeadersJsonTemplate } from "./mcp-credential-json";

describe("MCP credential JSON import", () => {
  it("imports one Cursor server with its URL and secret headers", () => {
    expect(parseMcpCredentialJson(JSON.stringify({
      mcpServers: {
        atlas: { url: "https://atlas.example/mcp", headers: { "x-api-key": "secret", "x-graph": "graph-a" } },
      },
    }))).toEqual({
      displayName: "atlas",
      url: "https://atlas.example/mcp",
      headers: [
        { name: "x-api-key", value: "secret", expires_at: "", sensitive: true },
        { name: "x-graph", value: "graph-a", expires_at: "", sensitive: true },
      ],
    });
  });

  it("round trips redacted secrets and ordinary headers for update", () => {
    const original = {
      displayName: "Atlas",
      url: "https://atlas.example/mcp",
      headers: [
        { name: "x-api-key", value: "", expires_at: "", sensitive: true },
        { name: "x-base-url", value: "https://data.example", expires_at: "", sensitive: false },
      ],
    };
    expect(parseMcpCredentialJson(staticHeadersJsonTemplate(original), {
      currentUrl: original.url,
      existingSecretNames: ["x-api-key"],
    })).toEqual(original);
  });

  it("rejects a blank new secret and a changed URL", () => {
    const input = JSON.stringify({
      url: "https://other.example/mcp",
      headers: { "x-api-key": "" },
    });
    expect(() => parseMcpCredentialJson(input)).toThrow("needs a value");
    expect(() => parseMcpCredentialJson(input, { currentUrl: "https://atlas.example/mcp" })).toThrow("cannot be changed");
  });
});
