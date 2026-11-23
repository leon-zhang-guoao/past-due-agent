import { describe, expect, it } from "vitest";
import { resolveMcpRequestHeadersFromCredential } from "../../apps/main-node/src/lib/mcp-credentials.js";

describe("resolveMcpRequestHeadersFromCredential", () => {
  it("maps a static bearer credential to the canonical authorization header", () => {
    expect(
      resolveMcpRequestHeadersFromCredential({
        auth: { type: "static_bearer", token: "secret" },
      }),
    ).toEqual({ authorization: "Bearer secret" });
  });

  it("preserves all static_headers without exposing a bearer-only assumption", () => {
    expect(
      resolveMcpRequestHeadersFromCredential({
        auth: {
          type: "static_headers",
          headers: [
            { name: "x-api-key", value: "gateway-key" },
            { name: "x-xidea-token", value: "xidea-token" },
          ],
        },
      }),
    ).toEqual({
      "x-api-key": "gateway-key",
      "x-xidea-token": "xidea-token",
    });
  });

  it("rejects malformed or reserved static headers defensively at resolution time", () => {
    expect(
      resolveMcpRequestHeadersFromCredential({
        auth: {
          type: "static_headers",
          headers: [{ name: "Authorization", value: "do not override" }],
        },
      }),
    ).toBeUndefined();
  });
});
