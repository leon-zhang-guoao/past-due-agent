import { Hono } from "hono";
import type { AgentService } from "@open-managed-agents/agents-store";
import type { AgentConfig, AskOmaBuilderAgentDraftPreview } from "@open-managed-agents/api-types";
import type { AuthActor } from "@open-managed-agents/auth";
import type { NodeResourceAccess } from "../lib/resource-access.js";

type Vars = { Variables: { tenant_id: string; auth_actor?: AuthActor } };
type Principal = Extract<AuthActor, { type: "user" | "api_key" }>;

export function buildAskOmaBuilderAgentDraftRoutes(deps: {
  agents: Pick<AgentService, "get" | "getVersion">;
  access: NodeResourceAccess;
  authDisabled?: boolean;
  authorizeLegacyAgentCreate?: (tenantId: string, actor: Principal) => Promise<boolean>;
}) {
  const app = new Hono<Vars>();
  app.get("/agents/:id/versions/:version/draft-preview", async (c) => {
    c.header("Cache-Control", "private, no-store");
    const tenantId = c.var.tenant_id;
    const actor = c.var.auth_actor;
    const agentId = c.req.param("id");
    const versionParam = c.req.param("version");
    const version = Number(versionParam);
    if (!/^[1-9]\d*$/.test(versionParam) || !Number.isSafeInteger(version)) {
      return c.json({ error: "A positive Agent version is required." }, 400);
    }

    const unavailable = () => c.json({ error: "Agent version is unavailable as a draft source." }, 404);
    if (!deps.authDisabled) {
      if (actor?.type !== "user" && actor?.type !== "api_key") {
        return c.json({ error: "Authentication is required to preview an Agent draft." }, 401);
      }
      const enforce = await deps.access.store.getMode(tenantId) === "enforce";
      if (enforce) {
        const context = await deps.access.context(tenantId, actor);
        if (!deps.access.permitted(context, "read", "agent", await deps.access.record(tenantId, "agent", agentId))) return unavailable();
        if (!deps.access.permitted(context, "create", "agent")) {
          return c.json({ error: "Permission to create an Agent is required." }, 403);
        }
      } else if (!await deps.authorizeLegacyAgentCreate?.(tenantId, actor)) {
        return c.json({ error: "Permission to create an Agent is required." }, 403);
      }
    }

    const current = await deps.agents.get({ tenantId, agentId });
    if (!current || current.archived_at || isInternal(current)) return unavailable();
    const source = current.version === version
      ? current
      : (await deps.agents.getVersion({ tenantId, agentId, version }))?.snapshot;
    if (!source || isInternal(source)) return unavailable();

    // Project reusable text only. Bindings can include private resources,
    // embedded tokens, stdio environment variables, and local runtime IDs.
    const rebind: AskOmaBuilderAgentDraftPreview["rebind"] = [
      { kind: source.runtime_binding ? "runtime" : "model", count: 1 },
    ];
    const dependencies: Array<[AskOmaBuilderAgentDraftPreview["rebind"][number]["kind"], number]> = [
      ["skill", source.skills?.length ?? 0],
      ["mcp_connection", source.mcp_servers?.length ?? 0],
      ["callable_agent", source.callable_agents?.length ?? 0],
      ["tool", source.tools?.filter((tool) => tool.type !== "mcp_toolset").length ?? 0],
      ["notification", Math.max(source.notification_destinations?.length ?? 0, source.notification_allowed_email_domains?.length ?? 0)],
      ["renderer", (source.presentation?.renderers ?? source.presentation?.capabilities)?.length ?? 0],
      ["prompt", source.appendable_prompts?.length ?? 0],
    ];
    for (const [kind, count] of dependencies) {
      if (count > 0) rebind.push({ kind, count });
    }
    const preview: AskOmaBuilderAgentDraftPreview = {
      source: { agent_id: agentId, version, name: source.name },
      draft: { name: source.name, description: source.description ?? "", system: source.system ?? "" },
      rebind,
    };
    return c.json(preview);
  });
  return app;
}

function isInternal(agent: AgentConfig): boolean {
  return Boolean(agent.metadata?.internal || agent.metadata?.restricted_package_test);
}
