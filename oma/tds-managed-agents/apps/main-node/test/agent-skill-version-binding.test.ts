import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { AgentService } from "../../../packages/agents-store/src/service.js";
import { InMemoryAgentRepo } from "../../../packages/agents-store/src/test-fakes.js";
import { SessionService } from "../../../packages/sessions-store/src/service.js";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes.js";
import { InMemoryKvStore } from "@open-managed-agents/kv-store/adapters/in-memory";
import { normalizeSkillBindings, SkillBindingError } from "@open-managed-agents/shared";
import { buildSessionRoutes } from "../../../packages/http-routes/src/sessions/index.js";
import { getSkillFiles, resolveCustomSkills } from "../../agent/src/harness/skills.js";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store/adapters/in-memory";
import { buildSkillsRoutes } from "../src/routes/skills.js";

const tenantId = "version-test";
async function fixture() {
  const kv = new InMemoryKvStore();
  const blob = new InMemoryBlobStore();
  const publish = async (version: string) => {
    await kv.put(`t:${tenantId}:skill:S`, JSON.stringify({ id: "S", name: "mutable-name", description: "mutable-description", latest_version: version }));
    await kv.put(`t:${tenantId}:skillver:S:${version}`, JSON.stringify({ version, files: [{ filename: "SKILL.md" }], metadata: { name: `skill-${version}`, display_title: `Skill ${version}`, description: `Description ${version}` } }));
    await blob.put(`t/${tenantId}/skills/S/${version}/SKILL.md`, new TextEncoder().encode(`Instructions ${version}`));
  };
  for (const version of ["v1", "v2", "v3"]) await publish(version);
  const skillCatalog = { get: (key: string) => kv.get(key), put: (key: string, value: string) => kv.put(key, value), hasFile: async (key: string) => !!await blob.get(key) };
  const agents = new AgentService({ repo: new InMemoryAgentRepo(), skillCatalog });
  const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog });
  const a1 = await agents.create({ tenantId, input: { name: "A", model: "model-1", harness: "default", skills: [{ skill_id: "S", type: "custom", version: "v3" }] } });
  const a2 = await agents.update({ tenantId, agentId: a1.id, input: { skills: [{ skill_id: "S", type: "custom", version: "v2" }], model: "model-2", harness: "deepagents" } });
  const create = async (snapshot: typeof a1) => (await sessions.create({ tenantId, agentId: snapshot.id, environmentId: "env", agentSnapshot: snapshot })).session;
  return { kv, blob, agents, sessions, a1, a2, publish, create };
}

describe("fixed Agent and Skill versions", () => {
  it("keeps old and new sessions on the selected Agent's concrete skills after v4 is published", async () => {
    const f = await fixture();
    const old1 = await f.create(f.a1);
    const old2 = await f.create(f.a2);
    await f.publish("v4");
    for (const [snapshot, expected, model, harness] of [[f.a1, "v3", "model-1", "default"], [f.a2, "v2", "model-2", "deepagents"]] as const) {
      const fresh = await f.create(snapshot);
      expect(fresh.agent_snapshot).toMatchObject({ model, harness, skills: [{ version: expected }] });
      const files = await getSkillFiles(fresh.agent_snapshot!.skills!, f.kv as never, f.blob as never, tenantId);
      expect(new TextDecoder().decode(files[0].files[0].bytes)).toBe(`Instructions ${expected}`);
      const reminders = await resolveCustomSkills(snapshot.skills!, f.kv as never, f.blob as never, tenantId, { mountRoot: "/skills" });
      expect(reminders[0].system_prompt_addition).toContain(`Description ${expected}`);
      expect(reminders[0].system_prompt_addition).toContain(`/skills/skill-${expected}/SKILL.md`);
    }
    expect((await f.sessions.get({ tenantId, sessionId: old1.id }))!.agent_snapshot!.skills![0].version).toBe("v3");
    expect((await f.sessions.get({ tenantId, sessionId: old2.id }))!.agent_snapshot!.skills![0].version).toBe("v2");
  });

  it("normalizes input defaults once and leaves concrete bindings unchanged on unrelated edits", async () => {
    const f = await fixture();
    const created = await f.agents.create({ tenantId, input: { name: "Default", model: "m", skills: [{ skill_id: "S", type: "custom", version: "latest" }] } });
    expect(created.skills![0].version).toBe("v3");
    await f.publish("v4");
    const changed = await f.agents.update({ tenantId, agentId: created.id, input: { system: "updated" } });
    expect(changed.skills![0].version).toBe("v3");
    expect((await f.agents.update({ tenantId, agentId: created.id, input: { system: "updated" } })).version).toBe(changed.version);
    expect((await normalizeSkillBindings([{ skill_id: "S", type: "custom" }], tenantId, f.kv))[0].version).toBe("v4");
  });

  it("blocks new retired bindings while preserving published Agent versions and executable snapshots", async () => {
    const f = await fixture();
    const before = await f.create(f.a1);
    await f.kv.put(`t:${tenantId}:skillretired:S`, "retired");
    const createNew = () => f.agents.create({
      tenantId, input: { name: "New", model: "model", skills: f.a2.skills },
    });
    await expect(createNew()).rejects.toThrow("retired");
    await expect(f.agents.update({
      tenantId, agentId: f.a2.id, input: { skills: f.a1.skills },
    })).rejects.toThrow("retired");
    const changed = await f.agents.update({
      tenantId, agentId: f.a2.id, input: { system: "Revised", skills: f.a2.skills },
    });
    expect(changed.skills).toEqual(f.a2.skills);
    const after = await f.create(f.a1);
    for (const session of [before, after]) {
      const files = await getSkillFiles(session.agent_snapshot!.skills!, f.kv as never, f.blob as never, tenantId);
      expect(new TextDecoder().decode(files[0].files[0].bytes)).toBe("Instructions v3");
    }
    await f.agents.update({ tenantId, agentId: f.a2.id, input: { skills: [] } });
    await expect(f.agents.update({
      tenantId, agentId: f.a2.id, input: { skills: f.a2.skills },
    })).rejects.toThrow("retired");
    await f.kv.delete(`t:${tenantId}:skillretired:S`);
    expect((await createNew()).skills).toEqual(f.a2.skills);
  });

  it("preserves an already-published concrete binding after catalog deletion", async () => {
    const f = await fixture();
    const key = `t:${tenantId}:skill:S`;
    const meta = JSON.parse((await f.kv.get(key))!);
    await f.kv.put(key, JSON.stringify({ ...meta, deleted_at: new Date().toISOString() }));

    await expect(f.agents.create({
      tenantId, input: { name: "New", model: "model", skills: f.a1.skills },
    })).rejects.toThrow("unavailable");
    const session = await f.create(f.a1);
    expect(session.agent_snapshot?.skills).toEqual(f.a1.skills);
    const files = await getSkillFiles(session.agent_snapshot!.skills!, f.kv as never, f.blob as never, tenantId);
    expect(new TextDecoder().decode(files[0].files[0].bytes)).toBe("Instructions v3");
  });

  it("rejects floating snapshots and missing versions without creating sessions", async () => {
    const f = await fixture();
    await expect(f.create({ ...f.a1, skills: [{ skill_id: "S", type: "custom", version: "latest" }] })).rejects.toBeInstanceOf(SkillBindingError);
    await expect(f.create({ ...f.a1, skills: [{ skill_id: "S", type: "custom", version: "missing" }] })).rejects.toBeInstanceOf(SkillBindingError);
    expect(await f.sessions.list({ tenantId })).toEqual([]);
    await f.blob.delete(`t/${tenantId}/skills/S/v3/SKILL.md`);
    await expect(f.create(f.a1)).rejects.toThrow("missing SKILL.md");
    expect(await f.sessions.list({ tenantId })).toEqual([]);
    await expect(getSkillFiles(f.a1.skills!, f.kv as never, f.blob as never, tenantId)).rejects.toThrow("missing SKILL.md");
  });

  it.each([false, true])("selects a historical Agent with a retired Skill independently of compatibility mode (%s)", async (anthropicSdkCompat) => {
    const f = await fixture();
    await f.kv.put(`t:${tenantId}:skillretired:S`, "retired");
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
    app.route("/sessions", buildSessionRoutes({
      anthropicSdkCompat,
      services: { agents: f.agents, sessions: f.sessions, kv: f.kv } as never,
      router: { init: async () => {} } as never,
      loadEnvironment: async () => ({ id: "env", name: "Env", config: { type: "cloud" } }) as never,
    }));
    const response = await app.request("/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: { id: f.a1.id, version: 1 }, environment_id: "env" }) });
    expect(response.status, await response.clone().text()).toBe(201);
    expect((await response.json()).agent).toMatchObject({ version: 1, harness: "default", skills: [{ version: "v3" }] });
  });

  it("prevents deleting pinned packages and retains unpinned execution bytes after logical deletion", async () => {
    const f = await fixture();
    const app = new Hono();
    app.use("*", async (c, next) => { c.set("tenant_id", tenantId); await next(); });
    app.route("/skills", buildSkillsRoutes({ kv: f.kv, filesBlob: f.blob }));
    expect((await app.request("/skills/S", { method: "DELETE" })).status).toBe(409);
    await f.kv.put(`t:${tenantId}:skill:unused`, JSON.stringify({ id: "unused", name: "unused", source: "custom", latest_version: "1" }));
    await f.kv.put(`t:${tenantId}:skillver:unused:1`, JSON.stringify({ version: "1", files: [{ filename: "SKILL.md" }] }));
    expect((await app.request("/skills/unused", { method: "DELETE" })).status).toBe(200);
    expect((await app.request("/skills/unused")).status).toBe(404);
    expect((await app.request("/skills/unused/versions/1")).status).toBe(404);
    expect((await app.request("/skills/unused/versions/1/download")).status).toBe(404);
    expect(await f.kv.get(`t:${tenantId}:skillver:unused:1`)).not.toBeNull();
  });
});
