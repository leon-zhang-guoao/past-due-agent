import { describe, expect, it } from "vitest";

import { buildCredentialUpdatePayload } from "./credential-update";

describe("buildCredentialUpdatePayload", () => {
  it("does not send an empty replacement token", () => {
    expect(buildCredentialUpdatePayload("static_bearer", {
      displayName: " GitHub ",
      token: "",
    })).toEqual({ display_name: "GitHub" });
  });

  it("sends only OAuth secrets the user explicitly replaces", () => {
    expect(buildCredentialUpdatePayload("mcp_oauth", {
      displayName: "Atlas OAuth",
      accessToken: "",
      refreshToken: " next-refresh-token ",
      clientSecret: "",
    })).toEqual({
      display_name: "Atlas OAuth",
      auth: { refresh_token: "next-refresh-token" },
    });
  });

  it("rotates a CLI token without changing its immutable identity", () => {
    expect(buildCredentialUpdatePayload("cap_cli", {
      displayName: "GitHub CLI",
      token: " new-token ",
    })).toEqual({
      display_name: "GitHub CLI",
      auth: { token: "new-token" },
    });
  });

  it("sends the complete static header list while preserving blank secret values", () => {
    expect(buildCredentialUpdatePayload("static_headers", {
      displayName: "Xidea gateway",
      headers: [
        { name: "x-api-key", value: "" },
        { name: "x-xidea-token", value: " rotated ", expires_at: "2027-01-01T00:00:00.000Z" },
      ],
    })).toEqual({
      display_name: "Xidea gateway",
      auth: {
        headers: [
          { name: "x-api-key", value: "" },
          { name: "x-xidea-token", value: " rotated ", expires_at: "2027-01-01T00:00:00.000Z" },
        ],
      },
    });
  });

  it("keeps ordinary connection headers separate from encrypted headers", () => {
    expect(buildCredentialUpdatePayload("static_headers", {
      displayName: "Atlassian gateway",
      headers: [
        { name: "x-api-key", value: "", sensitive: true },
        { name: "X-Atlassian-Jira-Url", value: "https://jira.company.com", sensitive: false },
      ],
    })).toEqual({
      display_name: "Atlassian gateway",
      auth: {
        headers: [{ name: "x-api-key", value: "" }],
        public_headers: [{ name: "X-Atlassian-Jira-Url", value: "https://jira.company.com" }],
      },
    });
  });
});
