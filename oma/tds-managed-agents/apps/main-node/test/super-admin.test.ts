import { describe, expect, it } from "vitest";
import { createSuperAdminAuthorizer } from "../src/lib/super-admin.js";

describe("createSuperAdminAuthorizer", () => {
  it("only authorizes configured cookie-session users, independent of workspace role", () => {
    const isSuperAdmin = createSuperAdminAuthorizer(" Platform.Admin@example.com, ops@example.com ");

    expect(isSuperAdmin({ type: "user", id: "u1", email: "platform.admin@EXAMPLE.com" })).toBe(true);
    expect(isSuperAdmin({ type: "user", id: "u2", email: "workspace-owner@example.com" })).toBe(false);
    expect(isSuperAdmin({ type: "api_key", id: "ak1", name: "owner key" })).toBe(false);
  });

  it("fails closed when no deployment allowlist is configured", () => {
    const isSuperAdmin = createSuperAdminAuthorizer(undefined);
    expect(isSuperAdmin({ type: "user", id: "u1", email: "admin@example.com" })).toBe(false);
  });
});
