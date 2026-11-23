import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index.js";
import type { EnvironmentConfig } from "@open-managed-agents/shared";

describe("session thread stream tenant isolation", () => {
  for (const suffix of ["stream", "events/stream"]) {
    it(`validates the parent session before opening ${suffix}`, async () => {
      let streamCalls = 0;
      const app = new Hono<{ Variables: { tenant_id: string } }>();
      app.use("*", async (c, next) => {
        c.set("tenant_id", "tenant-a");
        await next();
      });
      app.route("/sessions", buildSessionRoutes({
        services: {
          sessions: { get: async () => null },
        } as never,
        router: {
          streamEvents: async () => {
            streamCalls += 1;
            return {
              close() {},
              async *[Symbol.asyncIterator]() {},
            };
          },
        } as never,
      }));

      const response = await app.request(`/sessions/session-b/threads/thread-b/${suffix}`);

      expect(response.status).toBe(404);
      expect(streamCalls).toBe(0);
    });
  }
});

describe("session create default environment routing", () => {
  it("uses the tenant built-in environment when environment_id is omitted", async () => {
    const builtInEnv: EnvironmentConfig = {
      type: "environment",
      id: "env-built-in",
      name: "Built-in sandbox",
      config: {
        type: "built_in",
        kind: "built_in",
        default: true,
        sandbox: { provider: "openshell", image: "ant-worker:1.9.2" },
      },
      created_at: "2026-07-16T00:00:00.000Z",
    };
    let createdEnvironmentId = "";
    let initEnvironmentId = "";
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-a");
      await next();
    });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: {
          get: async () => ({
            id: "agent-1",
            tenant_id: "tenant-a",
            name: "Agent",
            model: "test-model",
            system: "test",
            tools: [],
            version: 1,
            created_at: "2026-07-16T00:00:00.000Z",
          }),
        },
        sessions: {
          create: async (input: { environmentId: string }) => {
            createdEnvironmentId = input.environmentId;
            return {
              session: {
                id: "sess-1",
                agent_id: "agent-1",
                environment_id: input.environmentId,
                title: "",
                vault_ids: [],
                status: "idle",
                created_at: "2026-07-16T00:00:00.000Z",
              },
              resources: [],
            };
          },
        },
      } as never,
      router: {
        init: async (_sessionId: string, params: { environmentId: string }) => {
          initEnvironmentId = params.environmentId;
        },
      } as never,
      loadDefaultEnvironment: async () => builtInEnv,
    }));

    const response = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent-1" }),
    });

    expect(response.status).toBe(201);
    expect(createdEnvironmentId).toBe("env-built-in");
    expect(initEnvironmentId).toBe("env-built-in");
    expect(await response.json()).toMatchObject({ environment_id: "env-built-in" });
  });

  it("still requires environment_id when no built-in environment exists", async () => {
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-a");
      await next();
    });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: {
          get: async () => ({
            id: "agent-1",
            tenant_id: "tenant-a",
            name: "Agent",
            model: "test-model",
            system: "test",
            tools: [],
            version: 1,
            created_at: "2026-07-16T00:00:00.000Z",
          }),
        },
      } as never,
      router: {} as never,
      loadDefaultEnvironment: async () => null,
    }));

    const response = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent-1" }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "environment_id is required for cloud agents",
    });
  });

  it("forces local runtime environment for runtime-bound agents even when a sandbox env is provided", async () => {
    let createdEnvironmentId = "";
    let localRuntimeInitCalls = 0;
    let sandboxInitCalls = 0;
    const app = new Hono<{ Variables: { tenant_id: string } }>();
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-a");
      await next();
    });
    app.route("/sessions", buildSessionRoutes({
      services: {
        agents: {
          get: async () => ({
            id: "agent-1",
            tenant_id: "tenant-a",
            name: "Hermes Agent",
            system: "test",
            tools: [],
            version: 1,
            created_at: "2026-07-16T00:00:00.000Z",
            runtime_binding: {
              runtime_id: "rt-hermes",
              acp_agent_id: "hermes",
            },
          }),
        },
        sessions: {
          create: async (input: { environmentId: string }) => {
            createdEnvironmentId = input.environmentId;
            return {
              session: {
                id: "sess-1",
                agent_id: "agent-1",
                environment_id: input.environmentId,
                title: "",
                vault_ids: [],
                status: "idle",
                created_at: "2026-07-16T00:00:00.000Z",
              },
              resources: [],
            };
          },
        },
      } as never,
      router: {
        init: async () => {
          sandboxInitCalls += 1;
        },
      } as never,
      lifecycle: {
        initLocalRuntimeSession: async () => {
          localRuntimeInitCalls += 1;
        },
      },
      localRuntimeEnvId: "env-local-runtime",
      loadEnvironment: async ({ environmentId }) => ({
        id: environmentId,
        runtime: "local",
        sandbox_template: null,
      }) as never,
    }));

    const response = await app.request("/sessions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "agent-1", environment_id: "env-sandbox" }),
    });

    expect(response.status).toBe(201);
    expect(createdEnvironmentId).toBe("env-local-runtime");
    expect(localRuntimeInitCalls).toBe(1);
    expect(sandboxInitCalls).toBe(0);
    expect(await response.json()).toMatchObject({ environment_id: "env-local-runtime" });
  });
});
