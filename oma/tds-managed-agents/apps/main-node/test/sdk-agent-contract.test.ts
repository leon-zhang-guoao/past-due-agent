import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { OpenMA } from "../../../packages/sdk/src/index.js";
import { AgentService } from "../../../packages/agents-store/src/service.js";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes.js";
import { InMemoryKvStore } from "../../../packages/kv-store/src/adapters/in-memory.js";
import { buildAgentRoutes } from "../../../packages/http-routes/src/agents/index.js";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index.js";
import { SessionService } from "../../../packages/sessions-store/src/service.js";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes.js";
import { InMemoryBlobStore } from "../../../packages/blob-store/src/adapters/in-memory.js";
import { SkillBindingError } from "@open-managed-agents/shared";

async function fixture() {
  const kv = new InMemoryKvStore();
  const blob = new InMemoryBlobStore();
  const skillCatalog = { get: (key: string) => kv.get(key), put: (key: string, value: string) => kv.put(key, value), hasFile: async (key: string) => !!await blob.get(key) };
  const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog });
  const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog });
  const app = new Hono();
  app.use("*", async (c, next) => { c.set("tenant_id", "sdk-test"); await next(); });
  app.onError((error, c) => {
    // main-node's public error mapping; keep real Skill validation enabled.
    if (error instanceof SkillBindingError) return c.json({ error: error.message, code: error.code }, 422);
    throw error;
  });
  app.route("/v1/agents", buildAgentRoutes({
    services: { agents } as never,
    anthropicSdkCompat: true,
    validateModel: async (_tenant, model) => ({ valid: (typeof model === "string" ? model : model.id) !== "invalid", error: "Unknown model" }),
  }));
  app.route("/v1/sessions", buildSessionRoutes({
    services: { agents, sessions, kv } as never,
    anthropicSdkCompat: true,
    router: { init: async () => {} } as never,
    loadEnvironment: async () => ({ id: "env", name: "Environment", config: { type: "cloud" }, created_at: "2026-10-30T00:00:00Z" }),
  }));
  const oma = new OpenMA({ apiKey: "test", baseUrl: "https://oma.test", fetch: (url, init) => app.request(String(url), init) });
  return { oma, kv, blob };
}

describe("OMA SDK Agent HTTP contracts", () => {
  it("keeps the legacy archived option useful against the REST archive filter", async () => {
    const { oma } = await fixture();
    const active = await oma.agents.create({ name: "Active", model: "m", system: "Help" });
    const archived = await oma.agents.create({ name: "Archived", model: "m", system: "Help" });
    await oma.agents.archive(archived.id);
    expect((await (await oma.raw("GET", "/v1/agents?include_archived=false")).json()).data.map((a: { id: string }) => a.id)).toEqual([active.id]);
    expect((await oma.agents.list({ archived: false })).data.map(a => a.id)).toEqual([active.id]);
    expect((await oma.agents.list({ archived: true })).data.map(a => a.id).sort()).toEqual([active.id, archived.id].sort());
  });

  it("publishes fixed Skill bindings and retains a historical Agent in a new Session", async () => {
    const { oma, kv, blob } = await fixture();
    await kv.put("t:sdk-test:skill:S", JSON.stringify({ latest_version: "1" }));
    for (const version of ["1", "2"]) {
      await kv.put(`t:sdk-test:skillver:S:${version}`, JSON.stringify({ version, files: [{ filename: "SKILL.md" }] }));
      await blob.put(`t/sdk-test/skills/S/${version}/SKILL.md`, new TextEncoder().encode(`Skill ${version}`));
    }
    const agent = await oma.agents.create({
      name: "Skilled", model: { id: "m", speed: "fast" },
      skills: [{ skill_id: "S", type: "custom" }],
      _oma: { harness: "default", aux_model: "aux" },
    });
    expect(agent.skills).toEqual([{ skill_id: "S", type: "custom", version: "1" }]);
    expect(agent.model).toEqual({ id: "m", speed: "fast" });
    expect(agent._oma).toMatchObject({ harness: "default", aux_model: { id: "aux", speed: "standard" } });
    expect(agent.system).toBeNull();
    const updated = await oma.agents.update(agent.id, { version: agent.version, system: "Version two", skills: [{ skill_id: "S", type: "custom", version: "2" }] });
    expect(updated.version).toBe(2);
    await expect(oma.agents.update(agent.id, { version: agent.version, system: "Stale" })).rejects.toMatchObject({ status: 409 });
    expect((await oma.agents.get(agent.id, { version: 1 })).skills[0].version).toBe("1");
    const session = await oma.sessions.create({ agent: { id: agent.id, version: 1 }, environment_id: "env" });
    expect(session).toMatchObject({ agent: { version: 1, skills: [{ version: "1" }] } });
    await expect(oma.agents.create({ name: "Missing", model: "m", skills: [{ skill_id: "S", type: "custom", version: "missing" }] })).rejects.toMatchObject({ status: 422 });
    await expect(oma.agents.create({ name: "Bad model", model: "invalid" })).rejects.toMatchObject({ status: 400 });
  });

  it("reads real REST filters and rejects conflicting pagination and invalid input", async () => {
    const { oma } = await fixture();
    const agent = await oma.agents.create({ name: "Find me", model: "m", _oma: { harness: "default" } });
    expect((await oma.agents.list({ q: "Find", harness: "default", model: "m", status: "active" })).data[0].id).toBe(agent.id);
    expect((await oma.agents.list({ model: "different" })).data).toEqual([]);
    await expect(oma.agents.list({ created_after: "not-a-date" })).rejects.toMatchObject({ status: 400 });
    await expect(oma.agents.list({ page: "a", cursor: "b" })).rejects.toMatchObject({ status: 400 });
    await expect(oma.agents.get(agent.id, { version: 999 })).rejects.toMatchObject({ status: 404 });
    await oma.agents.archive(agent.id);
    expect((await oma.agents.list({ archived: false, include_archived: true })).data).toHaveLength(1);
    expect((await oma.agents.list({ include_archived: true, status: "active" })).data).toEqual([]);
  });

  it("creates local-runtime configurations without inventing a model or personal identity", async () => {
    const { oma } = await fixture();
    const agent = await oma.agents.create({
      name: "Local", _oma: { harness: "acp-proxy", runtime_binding: { runtime_id: "runtime", acp_agent_id: "codex" } },
    });
    expect(agent.model.id).toBe("");
    expect(agent._oma?.runtime_binding).toEqual({ runtime_id: "runtime", acp_agent_id: "codex" });
    expect(agent._oma?.harness).toBe("acp-proxy");
  });
});
