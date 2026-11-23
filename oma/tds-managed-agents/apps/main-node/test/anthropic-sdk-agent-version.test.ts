import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildAgentRoutes } from "../../../packages/http-routes/src/agents/index.js";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index.js";
import type { AgentConfig, EnvironmentConfig } from "@open-managed-agents/shared";

const createdAt = "2026-07-28T00:00:00.000Z";

const agentV1: AgentConfig = {
  id: "agent-1",
  name: "Versioned agent",
  model: "model-v1",
  system: "version one",
  tools: [],
  version: 1,
  created_at: createdAt,
};

const agentV2: AgentConfig = {
  ...agentV1,
  model: "model-v2",
  system: "version two",
  version: 2,
  updated_at: createdAt,
};

const environment: EnvironmentConfig = {
  type: "environment",
  id: "env-1",
  name: "Test environment",
  config: { type: "self_hosted" },
  created_at: createdAt,
};

function appWithTenant() {
  const app = new Hono<{ Variables: { tenant_id: string } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-a");
    await next();
  });
  return app;
}

describe("On-Prem Anthropic SDK agent version compatibility", () => {
  it("retrieves the requested historical agent version", async () => {
    const app = appWithTenant();
    app.route("/agents", buildAgentRoutes({
      anthropicSdkCompat: true,
      services: {
        agents: {
          get: async () => ({ ...agentV2, tenant_id: "tenant-a" }),
          getVersion: async () => ({
            agent_id: agentV1.id,
            tenant_id: "tenant-a",
            version: 1,
            snapshot: agentV1,
            created_at: createdAt,
          }),
        },
      } as never,
    }));

    const response = await app.request("/agents/agent-1?version=1");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: "agent-1",
      version: 1,
      system: "version one",
      model: { id: "model-v1" },
    });
  });

  it("accepts the official page token and emits next_page", async () => {
    let receivedCursor: string | undefined;
    const app = appWithTenant();
    app.route("/agents", buildAgentRoutes({
      anthropicSdkCompat: true,
      services: {
        agents: {
          listPage: async (input: { cursor?: string }) => {
            receivedCursor = input.cursor;
            return { items: [{ ...agentV2, tenant_id: "tenant-a" }], nextCursor: "next-token" };
          },
        },
      } as never,
    }));

    const response = await app.request("/agents?page=official-token&limit=1");

    expect(response.status).toBe(200);
    expect(receivedCursor).toBe("official-token");
    expect(await response.json()).toMatchObject({ next_page: "next-token" });
  });

  it("persists the requested historical snapshot when creating a session", async () => {
    let persistedSnapshot: AgentConfig | undefined;
    let initializedSnapshot: AgentConfig | undefined;
    const app = appWithTenant();
    app.route("/sessions", buildSessionRoutes({
      anthropicSdkCompat: true,
      services: {
        agents: {
          get: async () => ({ ...agentV2, tenant_id: "tenant-a" }),
          getVersion: async () => ({
            agent_id: agentV1.id,
            tenant_id: "tenant-a",
            version: 1,
            snapshot: agentV1,
            created_at: createdAt,
          }),
        },
        sessions: {
          create: async (input: { agentSnapshot: AgentConfig }) => {
            persistedSnapshot = input.agentSnapshot;
            return {
              session: {
                id: "sess-1",
                agent_id: "agent-1",
                environment_id: "env-1",
                title: "",
                vault_ids: [],
                status: "idle",
                agent_snapshot: input.agentSnapshot,
                created_at: createdAt,
              },
              resources: [],
            };
          },
        },
      } as never,
      router: {
        init: async (_sessionId: string, input: { agentSnapshot: AgentConfig }) => {
          initializedSnapshot = input.agentSnapshot;
        },
      } as never,
      loadEnvironment: async () => environment,
    }));

    const response = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent: { id: "agent-1", version: 1 },
        environment_id: "env-1",
      }),
    });

    expect(response.status).toBe(201);
    expect(persistedSnapshot).toMatchObject({ version: 1, system: "version one" });
    expect(initializedSnapshot).toMatchObject({ version: 1, system: "version one" });
    expect(await response.json()).toMatchObject({
      agent: {
        type: "agent",
        version: 1,
        model: { id: "model-v1", speed: "standard" },
        tools: [],
        skills: [],
        mcp_servers: [],
      },
    });
  });

});
