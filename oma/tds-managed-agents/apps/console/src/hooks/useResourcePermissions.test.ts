import { describe, expect, it } from "vitest";
import { resourcePermissions, type ResourceAccessFields } from "./useResourcePermissions";
import type { WorkspaceAccessSelf } from "./useWorkspaceRole";

const self: WorkspaceAccessSelf = { mode: "enforce", role: "operator", principal: { type: "user", id: "u1" } };
const own: ResourceAccessFields = { id: "a1", owner: { type: "user", id: "u1" }, visibility: "private", migration_state: "resolved" };

describe("resource permission affordances", () => {
  it.each(["legacy", "shadow"] as const)("preserves %s actions but does not grant sharing", mode => {
    const p = resourcePermissions({ ...self, mode, role: "member" });
    expect(p.canCreate("agent")).toBe(true);
    expect(p.canUpdate("agent", { id: "legacy" })).toBe(true);
    expect(p.canDelete("skill", { id: "legacy" })).toBe(true);
    expect(p.canChangeVisibility("agent", own)).toBe(false);
  });
  it("fails closed while access is unavailable", () => {
    const p = resourcePermissions();
    expect(p.canCreate("file")).toBe(false);
    expect(p.canDelete("agent", own)).toBe(false);
    expect(p.canChangeVisibility("agent", own)).toBe(false);
  });
  it("lets a member create and maintain private resources they own", () => {
    expect(resourcePermissions(self).canUpdate("agent", own)).toBe(true);
    const p = resourcePermissions({ ...self, role: "member" });
    for (const type of ["agent", "skill"] as const) {
      expect(p.canCreate(type)).toBe(true);
      expect(p.canUpdate(type, own)).toBe(true);
      expect(p.canDelete(type, own)).toBe(true);
      expect(p.canUse(type, own)).toBe(true);
      expect(p.canChangeVisibility(type, own)).toBe(false);
    }
    for (const type of ["memory_store", "vault"] as const) {
      expect(p.canCreate(type)).toBe(true);
      expect(p.canUpdate(type, own)).toBe(true);
      expect(p.canDelete(type, own)).toBe(true);
      expect(p.canUse(type, own)).toBe(true);
      expect(p.canChangeVisibility(type, own)).toBe(false);
    }
    expect(p.canUpdate("file", own)).toBe(true);
    expect(p.canUpdate("session", own)).toBe(true);
  });
  it("allows shared resource use without editing or sharing authority", () => {
    const p = resourcePermissions(self);
    const shared = { ...own, visibility: "workspace" as const, owner: { type: "system", id: "tenant" } };
    expect(p.canUse("agent", shared)).toBe(true);
    expect(p.canUpdate("agent", shared)).toBe(false);
    expect(p.canDelete("agent", shared)).toBe(false);
    expect(p.canChangeVisibility("agent", shared)).toBe(false);
    expect(p.canUse("session", shared)).toBe(false);
  });
  it.each(["needs_review", "unresolved", "pending_review"])("blocks unresolved ownership (%s)", migration_state => {
    const p = resourcePermissions(self);
    expect(p.canUpdate("agent", { ...own, migration_state })).toBe(false);
    expect(p.canChangeVisibility("file", { ...own, migration_state })).toBe(false);
  });
  it("reserves cross-owner visibility changes for human administrators", () => {
    const human = resourcePermissions({ ...self, role: "admin" });
    const key = resourcePermissions({ ...self, role: "admin", principal: { type: "api_key", id: "k1" } });
    expect(human.canChangeVisibility("agent", own)).toBe(true);
    expect(key.canUpdate("agent", own)).toBe(true);
    expect(key.canChangeVisibility("agent", own)).toBe(false);
    expect(key.canChangeVisibility("agent", { ...own, owner: { type: "api_key", id: "k1" } })).toBe(false);
    expect(resourcePermissions({ ...self, role: "owner", principal: { type: "api_key", id: "k1" } }).canCreate("agent")).toBe(false);
    expect(resourcePermissions({ ...self, role: "operator", principal: { type: "api_key", id: "k1" } }).canCreate("vault")).toBe(false);
  });
});
