import { MCP_REGISTRY } from "@open-managed-agents/integrations-core/mcp-registry";
import type { AskOmaBuilderAvailableConnection } from "./ask-oma-diagnostic-session-service.js";
import type { McpRegistryStore } from "./mcp-registry-store.js";

/** Use the registry's access rules; never accept a recommendation catalog from the browser. */
export async function listAskOmaBuilderAvailableConnections(input: {
  tenantId: string;
  actor?: { type: "user" | "api_key"; id: string };
  store: Pick<McpRegistryStore, "list">;
  context: (tenantId: string, actor: { type: "user" | "api_key"; id: string }) => Promise<{ role: string } | null>;
  authDisabled?: boolean;
}): Promise<AskOmaBuilderAvailableConnection[]> {
  const actor = input.authDisabled ? { type: "user" as const, id: "auth-disabled-local" } : input.actor;
  const access = actor ? input.authDisabled ? { role: "owner" } : await input.context(input.tenantId, actor) : null;
  if (!actor || !access) return [];
  const registered = await input.store.list(input.tenantId, actor, access.role === "admin" || access.role === "owner");
  const builtins = MCP_REGISTRY.filter((entry) => entry.business);
  const builtinUrls = new Set(builtins.map((entry) => new URL(entry.url).toString()));
  return [
    ...registered.filter((entry) => !builtinUrls.has(new URL(entry.url).toString())).map((entry) => ({
      connection_id: entry.id,
      name: entry.name,
      description: entry.description,
      systems: entry.systems,
      data: entry.data,
    })),
    ...builtins.map((entry) => ({
      connection_id: entry.id,
      name: entry.name,
      description: entry.business!.description,
      systems: [entry.business!.system],
      data: entry.business!.data,
    })),
  ];
}
