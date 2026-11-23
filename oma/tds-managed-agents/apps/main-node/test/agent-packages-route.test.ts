import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { InMemoryKvStore } from "@open-managed-agents/kv-store/adapters/in-memory";
import { createInMemoryAgentService } from "@open-managed-agents/agents-store/test-fakes";
import { buildAgentPackageRoutes } from "../src/routes/agent-packages.js";

function api(options: Pick<Parameters<typeof buildAgentPackageRoutes>[0], "startRestrictedTestSession" | "startRestrictedTestWorkflow" | "registerPublishedAgentAccess" | "authorizeAgentUpdate" | "isConfiguredModel"> = {}) {
  const { service: agents } = createInMemoryAgentService();
  const app = new Hono<{ Variables: { tenant_id: string; auth_actor: { type: "user"; id: string } } }>();
  app.use("*", async (c, next) => {
    c.set("tenant_id", "tenant-1");
    c.set("auth_actor", { type: "user", id: "user-1" });
    await next();
  });
  app.route("/v1/agent-packages", buildAgentPackageRoutes({ kv: new InMemoryKvStore(), agents, ...options }));
  return { app, agents };
}

describe("agent package routes", () => {
  it.each([
    ["claude-sonnet-4-6", "default", "agents[0].model"],
    ["workspace-model", "missing", "agents[0].harness"],
    ["workspace-model", "default", undefined],
  ])("checks target configuration for %s with %s before publication", async (model, harness, issuePath) => {
    const { app, agents } = api({
      isConfiguredModel: async (tenantId, modelId) => tenantId === "tenant-1" && modelId === "workspace-model",
    });
    const createAgent = vi.spyOn(agents, "create");
    const response = await app.request("/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "configured-agent",
        display_name: "Configured Agent",
        agents: [{ key: "main", name: "Main", model, harness, system: "Help." }],
      }),
    });
    expect(response.status).toBe(201);
    const draft = await response.json() as { id: string };
    const path = `/v1/agent-packages/${draft.id}`;
    const validation = await app.request(`${path}/validate`, { method: "POST" });
    expect(await validation.json()).toMatchObject(issuePath
      ? { valid: false, issues: [{ path: issuePath }] }
      : { valid: true, issues: [] });
    const publication = await app.request(`${path}/publish`, { method: "POST" });
    expect(publication.status).toBe(issuePath ? 422 : 201);
    expect(createAgent).toHaveBeenCalledTimes(issuePath ? 0 : 1);
  });


  it("rejects a malformed skill reference", async () => {
    const { app } = api();
    const response = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "digi-emt-eta",
        display_name: "Digi.EMT ETA",
        agents: [{
          key: "supervisor", name: "Supervisor", model: "claude-sonnet-4-6", system: "Coordinate ETA work.",
          skills: "not-an-array",
        }],
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      valid: false,
      issues: [{
        code: "invalid_skill_reference",
        path: "agents[0].skills",
        message: "Skill references must be an array.",
      }],
    });
  });

  it("rejects file assets because files are bound when a session is created", async () => {
    const { app } = api();
    const response = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "nifi-status-agent",
        display_name: "NiFi Status Agent",
        agents: [{ key: "nifi", name: "NiFi", model: "claude-sonnet-4-6", system: "Read-only." }],
        assets: [{ file_id: "file_nifi_runbook", mount_path: "runbook.md" }],
      }),
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      valid: false,
      issues: [{
        code: "unsupported_field",
        path: "assets",
        message: "Agent packages cannot contain file assets; bind Files to a Session at runtime.",
      }],
    });
  });

  it("persists a portable draft and retrieves it from the OMA API", async () => {
    const { app } = api();
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "digi-emt-eta",
        display_name: "Digi.EMT ETA",
        agents: [{
          key: "supervisor", name: "Supervisor", model: "claude-sonnet-4-6", system: "Coordinate ETA work.",
          skills: [{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }],
        }],
      }),
    });
    expect(created.status).toBe(201);
    const draft = await created.json() as {
      id: string;
      status: string;
      created_by: { id: string };
      agents: Array<{ skills?: Array<{ skill_id: string; type?: string; version?: string }> }>;
    };
    expect(draft.status).toBe("draft");
    expect(draft.created_by.id).toBe("user-1");
    expect(draft.agents[0].skills).toEqual([{ skill_id: "skill_eta_playbook", type: "prompt", version: "3" }]);

    const fetched = await app.request(`http://oma.test/v1/agent-packages/${draft.id}`);
    expect(fetched.status).toBe(200);
    expect(await fetched.json()).toMatchObject({ id: draft.id, name: "digi-emt-eta" });

    const validation = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/validate`, { method: "POST" });
    expect(validation.status).toBe(200);
    expect(await validation.json()).toEqual({ valid: true, issues: [] });

    const updated = await app.request(`http://oma.test/v1/agent-packages/${draft.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "digi-emt-eta",
        display_name: "Digi.EMT ETA v2",
        agents: [{ key: "supervisor", name: "Supervisor", model: "claude-sonnet-4-6", system: "Coordinate ETA work with evidence." }],
      }),
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ id: draft.id, revision: 2, display_name: "Digi.EMT ETA v2" });

    const original = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/revisions/1`);
    expect(original.status).toBe(200);
    expect(await original.json()).toMatchObject({ id: draft.id, revision: 1, display_name: "Digi.EMT ETA" });

  });

  it("publishes a package as visible OMA agents and resolves package-local delegation", async () => {
    const { app, agents } = api();
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "nifi-status-agent",
        display_name: "NiFi Status Agent",
        agents: [
          {
            key: "supervisor",
            name: "NiFi Supervisor",
            model: "claude-sonnet-4-6",
            system: "Coordinate read-only NiFi status investigations.",
            callable_agents: ["reader"],
          },
          {
            key: "reader",
            name: "NiFi Reader",
            model: "claude-sonnet-4-6",
            system: "Read NiFi graph data.",
          },
        ],
      }),
    });
    const draft = await created.json() as { id: string; revision: number };

    const published = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

    expect(published.status).toBe(201);
    const publication = await published.json() as {
      package_id: string;
      revision: number;
      agents: Array<{ key: string; agent_id: string; name: string }>;
    };
    expect(publication).toMatchObject({ package_id: draft.id, revision: 1 });
    expect(publication.agents).toHaveLength(2);

    const reader = publication.agents.find((agent) => agent.key === "reader")!;
    const supervisor = publication.agents.find((agent) => agent.key === "supervisor")!;
    const supervisorConfig = await agents.get({ tenantId: "tenant-1", agentId: supervisor.agent_id });
    expect(supervisorConfig).toMatchObject({
      name: "NiFi Supervisor",
      callable_agents: [{ type: "agent", id: reader.agent_id, version: 1 }],
      metadata: { agent_package: { id: draft.id, revision: 1, key: "supervisor" } },
    });
    const visible = await agents.list({ tenantId: "tenant-1", includeArchived: false });
    expect(visible.map((agent) => agent.id)).toEqual(expect.arrayContaining([
      supervisor.agent_id,
      reader.agent_id,
    ]));
  });

  it("publishes a reviewed Package as a version-checked update instead of creating another Agent", async () => {
    const authorizeAgentUpdate = vi.fn(async () => true);
    const { app, agents } = api({ authorizeAgentUpdate });
    const original = await agents.create({
      tenantId: "tenant-1",
      input: {
        name: "Past due monitor", model: "model-a", system: "Original instructions.",
        skills: [{ skill_id: "skill_old", type: "custom" }],
        mcp_servers: [{ name: "old-server", type: "http", url: "https://old.example.test/mcp" }],
      },
    });
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "past-due-monitor-update",
        display_name: "Past due monitor update",
        agents: [{
          key: "primary", name: "Past due monitor", model: "model-a", system: "Updated instructions.",
          mcp_servers: [{ name: "events", type: "sse", url: "https://events.example.test/sse" }],
          update_target: { agent_id: original.id, base_version: original.version },
        }],
      }),
    });
    const draft = await created.json() as { id: string };
    const published = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, { method: "POST" });
    expect(published.status).toBe(201);
    expect(authorizeAgentUpdate).toHaveBeenCalledWith({ tenantId: "tenant-1", agentId: original.id, actor: { type: "user", id: "user-1" } });
    const publication = await published.json() as { agents: Array<{ agent_id: string; version: number }> };
    expect(publication.agents).toEqual([{ agent_id: original.id, version: original.version + 1, key: "primary", name: "Past due monitor" }]);
    expect((await agents.list({ tenantId: "tenant-1", includeArchived: false })).filter((agent) => agent.name === "Past due monitor")).toHaveLength(1);
    const updated = await agents.get({ tenantId: "tenant-1", agentId: original.id });
    expect(updated?.mcp_servers).toEqual([{ name: "events", type: "sse", url: "https://events.example.test/sse" }]);
    expect(updated?.skills).toEqual([]);
  });

  it("publishes an untyped Builder skill binding as a custom Skill", async () => {
    const { app, agents } = api();
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "custom-skill-agent",
        display_name: "Custom Skill Agent",
        agents: [{
          key: "primary",
          name: "Custom Skill Agent",
          model: "claude-sonnet-4-6",
          system: "Use the published playbook.",
          skills: [{ skill_id: "skill_playbook", version: "3" }],
        }],
      }),
    });
    const draft = await created.json() as { id: string };

    const published = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const body = await published.json() as { agents: Array<{ agent_id: string }> };

    expect((await agents.get({ tenantId: "tenant-1", agentId: body.agents[0].agent_id }))?.skills)
      .toEqual([{ skill_id: "skill_playbook", type: "custom", version: "3" }]);
  });

  it("preserves the package visibility selected by the Builder at publication", async () => {
    const registerPublishedAgentAccess = vi.fn(async () => undefined);
    const { app } = api({ registerPublishedAgentAccess });
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        name: "shared-monitor", display_name: "Shared monitor", visibility: "workspace",
        agents: [{ key: "primary", name: "Shared monitor", model: "model", system: "Monitor." }],
      }),
    });
    const draft = await created.json() as { id: string };
    const published = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const body = await published.json() as { agents: Array<{ agent_id: string }> };
    expect(registerPublishedAgentAccess).toHaveBeenCalledWith(expect.objectContaining({
      agentId: body.agents[0].agent_id, visibility: "workspace",
    }));
  });

  it("preserves portable tool approvals and renderer selections at publication", async () => {
    const { app, agents } = api();
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        name: "presented-monitor", display_name: "Presented monitor",
        agents: [{
          key: "primary", name: "Presented monitor", model: "model", system: "Monitor.",
          tools: [{ type: "agent_toolset_20260401", default_config: { enabled: true, permission_policy: { type: "always_ask" } } }],
          presentation: { mode: "auto", renderers: [{ renderer: "org.apache.echarts", version: "1.0.0" }] },
        }],
      }),
    });
    const draft = await created.json() as { id: string };
    const published = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const body = await published.json() as { agents: Array<{ agent_id: string }> };
    expect(await agents.get({ tenantId: "tenant-1", agentId: body.agents[0].agent_id })).toMatchObject({
      tools: [{ type: "agent_toolset_20260401", default_config: { permission_policy: { type: "always_ask" } } }],
      presentation: { mode: "auto", renderers: [{ renderer: "org.apache.echarts", version: "1.0.0" }] },
    });
  });

  it("starts an explicit restricted test session only after package publication", async () => {
    const start = vi.fn(async () => ({ session_id: "sess_restricted_test" }));
    const { app } = api({ startRestrictedTestSession: start });
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        name: "past-due", display_name: "Past-due monitor",
        agents: [{ key: "primary", name: "Past-due monitor", model: "model", system: "Monitor risk." }],
      }),
    });
    const draft = await created.json() as { id: string };
    const beforePublish = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/test-sessions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ environment_id: "env_ready", prompt: "Summarize today's risk." }),
    });
    expect(beforePublish.status).toBe(409);

    await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const started = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/test-sessions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ environment_id: "env_ready", prompt: "Summarize today's risk." }),
    });
    expect(started.status).toBe(201);
    expect(await started.json()).toMatchObject({ session_id: "sess_restricted_test", restricted: true });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      packageId: draft.id, environmentId: "env_ready", prompt: "Summarize today's risk.",
    }));
  });

  it("starts a durable platform-owned workflow when the runtime supports it", async () => {
    const startWorkflow = vi.fn(async () => ({ workflow_run_id: "wr_restricted_test" }));
    const { app } = api({ startRestrictedTestWorkflow: startWorkflow });
    const created = await app.request("http://oma.test/v1/agent-packages", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        name: "past-due", display_name: "Past-due monitor",
        agents: [{ key: "primary", name: "Past-due monitor", model: "model", system: "Monitor risk." }],
      }),
    });
    const draft = await created.json() as { id: string };
    await app.request(`http://oma.test/v1/agent-packages/${draft.id}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    const started = await app.request(`http://oma.test/v1/agent-packages/${draft.id}/test-sessions`, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": "test-request" },
      body: JSON.stringify({ environment_id: "env_ready", prompt: "Summarize today's risk." }),
    });
    expect(started.status).toBe(202);
    expect(await started.json()).toMatchObject({ workflow_run_id: "wr_restricted_test", restricted: true });
    expect(startWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      packageId: draft.id, environmentId: "env_ready", prompt: "Summarize today's risk.", idempotencyKey: "test-request",
    }));
  });
});
