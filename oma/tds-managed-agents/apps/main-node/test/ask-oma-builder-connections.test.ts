import { describe, expect, it, vi } from "vitest";
import { listAskOmaBuilderAvailableConnections } from "../src/lib/ask-oma-builder-connections.js";

describe("Ask OMA Builder connection catalog", () => {
  const actor = { type: "user" as const, id: "maker" };
  const registered = {
    id: "mcp_inventory", name: "Inventory", url: "https://internal.example/mcp", type: "http" as const,
    description: "Inventory operations", systems: ["ERP"], data: ["Stock levels"],
    visibility: "workspace" as const, owner_type: "user" as const, owner_id: "maker",
  };

  it("uses the registry visibility boundary and projects only descriptive metadata", async () => {
    const list = vi.fn().mockResolvedValue([registered, { ...registered, id: "mcp_slack", url: "https://mcp.slack.com/mcp" }]);
    const catalog = await listAskOmaBuilderAvailableConnections({
      tenantId: "tenant_a", actor, store: { list }, context: async () => ({ role: "operator" }),
    });
    expect(list).toHaveBeenCalledWith("tenant_a", actor, false);
    expect(catalog[0]).toEqual({ connection_id: "mcp_inventory", name: "Inventory", description: "Inventory operations", systems: ["ERP"], data: ["Stock levels"] });
    expect(catalog.find((entry) => entry.connection_id === "slack")).toMatchObject({ name: "Slack" });
    expect(catalog.some((entry) => entry.connection_id === "mcp_slack")).toBe(false);
    expect(catalog.every((entry) => !("url" in entry) && !("owner_id" in entry))).toBe(true);
  });

  it("does not expose a catalog without workspace membership", async () => {
    const list = vi.fn();
    expect(await listAskOmaBuilderAvailableConnections({
      tenantId: "tenant_a", actor, store: { list }, context: async () => null,
    })).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });

  it("matches the registry's local identity when authentication is disabled", async () => {
    const list = vi.fn().mockResolvedValue([]);
    await listAskOmaBuilderAvailableConnections({
      tenantId: "tenant_a", actor, store: { list }, context: async () => null, authDisabled: true,
    });
    expect(list).toHaveBeenCalledWith("tenant_a", { type: "user", id: "auth-disabled-local" }, true);
  });
});
