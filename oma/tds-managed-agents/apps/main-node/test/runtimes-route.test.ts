import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  buildRuntimeDaemonRoutes,
  buildRuntimeRoutes,
  type RuntimePairingStore,
  type RuntimeRegistry,
} from "../src/routes/runtimes.js";
import type { ApiKeyStorage, ApiKeyRecord } from "@open-managed-agents/http-routes";
import type {
  OnPremRuntimeAgentRecord,
  OnPremRuntimeRecord,
  OnPremRuntimeWorkRecord,
} from "../src/lib/on-prem-runtime-registry.js";

describe("on-prem runtime routes", () => {
  async function buildApp(options: { includeCustomSkill?: boolean; branchBaseline?: boolean } = {}) {
    let seq = 0;
    const registry = new InMemoryRuntimeRegistry();
    const pairing = new InMemoryRuntimePairingStore();
    const apiKeys = new InMemoryApiKeyStorage();
    const app = new Hono<{ Variables: { tenant_id: string; user_id?: string } }>();
    app.route(
      "/agents/runtime",
      buildRuntimeDaemonRoutes({
        registry,
        pairing,
        apiKeys,
        services: {
          sessions: {
            getById: async ({ sessionId }: { sessionId: string }) =>
              sessionId === "sess-local"
                ? {
                    id: "sess-local",
                    tenant_id: "tenant-1",
                    agent_id: "agent-1",
                    environment_id: "env-local-runtime",
                    title: "",
                    status: "idle",
                    vault_ids: [],
                    agent_snapshot: {
                      id: "agent-1",
                      name: "Hermes Agent",
                      system: "Reply from Hermes.",
                      model: "local-runtime",
                      runtime_binding: {
                        runtime_id: "rt_test_2",
                        acp_agent_id: "hermes",
                      },
                      ...(options.includeCustomSkill
                        ? { skills: [{ skill_id: "release-notes", type: "custom", version: "7" }] }
                        : {}),
                    },
                    environment_snapshot: null,
                    metadata: null,
                    created_at: "2026-07-16T00:00:00.000Z",
                    updated_at: null,
                    archived_at: null,
                    terminated_at: null,
                  }
                : null,
          },
        } as never,
        ids: { runtimeId: () => `rt_test_${++seq}` },
        tokens: {
          token: () => `sk_machine_test_${++seq}`,
          tokenId: () => `rtt_test_${++seq}`,
        },
        getSkillFiles: async ({ agent }) => agent.skills?.length
          ? [{
              skillId: "release-notes",
              skillName: "Release notes",
              files: [
                { filename: "SKILL.md", bytes: new TextEncoder().encode("# Release notes\n\nWrite release notes.") },
                { filename: "references/style.txt", bytes: new Uint8Array([0, 255, 7]) },
              ],
            }]
          : [],
        readBranchBaseline: async () => options.branchBaseline ? [{ path: "project/main.py",
          content: Buffer.from("print('branch')").toString("base64"), encoding: "base64" }] : [],
      }),
    );
    app.use("*", async (c, next) => {
      c.set("tenant_id", "tenant-1");
      c.set("user_id", "user-1");
      await next();
    });
    app.route(
      "/v1/runtimes",
      buildRuntimeRoutes({
        registry,
        pairing,
        apiKeys,
        ids: { runtimeId: () => `rt_test_${++seq}` },
        codes: { code: () => `code_test_${++seq}` },
        workIds: { workId: () => `rtw_test_${++seq}` },
        readBranchBaseline: async () => options.branchBaseline ? [{ path: "project/main.py",
          content: Buffer.from("print('branch')").toString("base64"), encoding: "base64" }] : [],
      }),
    );
    return app;
  }

  it("enrolls a connector host and lists it as online", async () => {
    const app = await buildApp();

    const enroll = await app.request("/v1/runtimes/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        machine_id: "vm-prod-1",
        hostname: "vm-prod-1.internal",
        os: "linux-x64",
        connector_version: "0.1.0",
      }),
    });

    expect(enroll.status).toBe(201);
    const enrolled = await enroll.json() as {
      runtime: { id: string; machine_id: string; status: string };
    };
    expect(enrolled.runtime).toMatchObject({
      id: "rt_test_1",
      machine_id: "vm-prod-1",
      status: "online",
    });

    const list = await app.request("/v1/runtimes");
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({
      runtimes: [expect.objectContaining({ id: "rt_test_1", hostname: "vm-prod-1.internal" })],
    });
  });

  it("records heartbeat and reported ACP agent capabilities", async () => {
    const app = await buildApp();
    await app.request("/v1/runtimes/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        machine_id: "vm-prod-1",
        hostname: "vm-prod-1.internal",
        os: "linux-x64",
      }),
    });

    const heartbeat = await app.request("/v1/runtimes/rt_test_1/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        connector_version: "0.1.1",
        metadata: { region: "corp-dc-1" },
      }),
    });
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toMatchObject({
      runtime: {
        id: "rt_test_1",
        connector_version: "0.1.1",
        metadata: { region: "corp-dc-1" },
      },
    });

    const capabilities = await app.request("/v1/runtimes/rt_test_1/capabilities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agents: [
          {
            id: "hermes",
            label: "Hermes",
            command: "hermes",
            args: ["acp"],
            path: "/usr/local/bin/hermes",
            version: "1.2.3",
          },
          {
            id: "openclaw",
            command: "openclaw",
            args: ["acp", "bridge"],
          },
        ],
      }),
    });
    expect(capabilities.status).toBe(200);
    expect(await capabilities.json()).toMatchObject({
      agents: [
        expect.objectContaining({ agent_id: "hermes", command: "hermes", args: ["acp"] }),
        expect.objectContaining({ agent_id: "openclaw", command: "openclaw" }),
      ],
    });

    const detail = await app.request("/v1/runtimes/rt_test_1");
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      runtime: { id: "rt_test_1" },
      agents: [
        expect.objectContaining({ agent_id: "hermes" }),
        expect.objectContaining({ agent_id: "openclaw" }),
      ],
    });
  });

  it("rejects malformed runtime and capability payloads", async () => {
    const app = await buildApp();

    const invalidEnroll = await app.request("/v1/runtimes/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ machine_id: "vm-prod-1" }),
    });
    expect(invalidEnroll.status).toBe(400);

    await app.request("/v1/runtimes/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        machine_id: "vm-prod-1",
        hostname: "vm-prod-1.internal",
        os: "linux-x64",
      }),
    });
    const invalidCapabilities = await app.request("/v1/runtimes/rt_test_1/capabilities", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agents: [{ id: "hermes" }] }),
    });
    expect(invalidCapabilities.status).toBe(400);
  });

  it("pairs the Console allow flow with daemon exchange", async () => {
    const app = await buildApp();

    const connect = await app.request("/v1/runtimes/connect-runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "state-123456" }),
    });
    expect(connect.status).toBe(200);
    const connected = await connect.json() as { code: string };
    expect(connected.code).toBe("code_test_1");

    const exchange = await app.request("/agents/runtime/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: connected.code,
        state: "state-123456",
        machine_id: "vm-hermes-1",
        hostname: "vm-hermes-1.internal",
        os: "linux-x64",
        version: "0.5.0",
        multi_tenant: true,
      }),
    });
    expect(exchange.status).toBe(200);
    expect(await exchange.json()).toMatchObject({
      runtime_id: "rt_test_2",
      token: "sk_machine_test_3",
      tenants: [
        expect.objectContaining({
          id: "tenant-1",
          name: "Victor's workspace",
          agent_api_key: expect.stringMatching(/^oma_/),
        }),
      ],
    });

    const list = await app.request("/v1/runtimes");
    expect(await list.json()).toMatchObject({
      runtimes: [
        expect.objectContaining({
          id: "rt_test_2",
          machine_id: "vm-hermes-1",
          hostname: "vm-hermes-1.internal",
        }),
      ],
    });
  });

  it("bundles the complete selected custom Skill package into an ACP runtime session", async () => {
    const app = await buildApp({ includeCustomSkill: true });
    const connect = await app.request("/v1/runtimes/connect-runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "state-123456" }),
    });
    expect(connect.status).toBe(200);
    const connected = await connect.json() as { code: string };
    const exchange = await app.request("/agents/runtime/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: connected.code,
        state: "state-123456",
        machine_id: "vm-prod-1",
        hostname: "vm-prod-1.internal",
        os: "linux-x64",
        version: "0.1.0",
        multi_tenant: true,
      }),
    });
    expect(exchange.status).toBe(200);
    const exchanged = await exchange.json() as { token: string };

    const bundle = await app.request("/agents/runtime/sessions/sess-local/bundle?agent_id=hermes", {
      headers: { authorization: `Bearer ${exchanged.token}` },
    });
    expect(bundle.status).toBe(200);
    const body = await bundle.json() as {
      files: Array<{ path: string; content: string; encoding?: string }>;
    };

    expect(body.files).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: ".agents/skills/release-notes/SKILL.md",
        encoding: "base64",
        content: Buffer.from("# Release notes\n\nWrite release notes.").toString("base64"),
      }),
      expect.objectContaining({
        path: ".agents/skills/release-notes/references/style.txt",
        encoding: "base64",
        content: Buffer.from([0, 255, 7]).toString("base64"),
      }),
    ]));
  });

  it("returns a JSON session bundle for runtime-bound ACP sessions", async () => {
    const app = await buildApp();
    await app.request("/v1/runtimes/connect-runtime", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "state-123456" }),
    });
    const exchange = await app.request("/agents/runtime/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code: "code_test_1",
        state: "state-123456",
        machine_id: "vm-hermes-1",
        hostname: "vm-hermes-1.internal",
        os: "linux-x64",
        version: "0.5.0",
        multi_tenant: true,
      }),
    });
    const exchanged = await exchange.json() as { token: string };

    const bundle = await app.request("/agents/runtime/sessions/sess-local/bundle?agent_id=hermes", {
      headers: { authorization: `Bearer ${exchanged.token}` },
    });

    expect(bundle.status).toBe(200);
    expect(bundle.headers.get("content-type")).toContain("application/json");
    expect(await bundle.json()).toMatchObject({
      files: [
        expect.objectContaining({
          path: "AGENTS.md",
          content: expect.stringContaining("Reply from Hermes."),
        }),
      ],
      local_skill_blocklist: [],
      mcp_servers: [],
      env: [],
    });
  });

  it("includes branch baseline bytes in the first-start runtime bundle", async () => {
    const app = await buildApp({ branchBaseline: true });
    await app.request("/v1/runtimes/connect-runtime", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "state-123456" }) });
    const exchange = await app.request("/agents/runtime/exchange", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "code_test_1", state: "state-123456", machine_id: "vm-hermes-1",
        hostname: "vm-hermes-1.internal", os: "linux-x64", version: "0.5.0", multi_tenant: true }) });
    const { token } = await exchange.json() as { token: string };
    const response = await app.request("/agents/runtime/sessions/sess-local/bundle?agent_id=hermes",
      { headers: { authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ branch_baseline: [{ path: "project/main.py",
      content: Buffer.from("print('branch')").toString("base64"), encoding: "base64" }] });
  });

  it("queues runtime work for connector polling and records results", async () => {
    const app = await buildApp();
    await app.request("/v1/runtimes/enroll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        machine_id: "vm-prod-1",
        hostname: "vm-prod-1.internal",
        os: "linux-x64",
      }),
    });

    const enqueue = await app.request("/v1/runtimes/rt_test_1/work", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          type: "session.start",
          session_id: "sess-1",
          tenant_id: "tenant-1",
          agent_id: "hermes",
        },
      }),
    });
    expect(enqueue.status).toBe(201);
    const queued = await enqueue.json() as { work: { id: string; state: string } };
    expect(queued.work).toMatchObject({ id: "rtw_test_2", state: "queued" });

    const poll = await app.request("/v1/runtimes/rt_test_1/work/poll");
    expect(poll.status).toBe(200);
    expect(await poll.json()).toMatchObject({
      work: {
        id: "rtw_test_2",
        state: "claimed",
        message: { type: "session.start", session_id: "sess-1" },
      },
    });

    const event = await app.request("/v1/runtimes/rt_test_1/work/rtw_test_2/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        event: { type: "session.ready", session_id: "sess-1" },
      }),
    });
    expect(event.status).toBe(200);
    expect(await event.json()).toMatchObject({
      work: {
        result_events: [{ type: "session.ready", session_id: "sess-1" }],
      },
    });

    const complete = await app.request("/v1/runtimes/rt_test_1/work/rtw_test_2/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: true }),
    });
    expect(complete.status).toBe(200);
    expect(await complete.json()).toMatchObject({
      work: { state: "completed", error: null },
    });
  });
});

class InMemoryRuntimeRegistry implements RuntimeRegistry {
  runtimes = new Map<string, OnPremRuntimeRecord>();
  agents = new Map<string, OnPremRuntimeAgentRecord[]>();
  work = new Map<string, OnPremRuntimeWorkRecord>();

  async enroll(input: Parameters<RuntimeRegistry["enroll"]>[0]): Promise<OnPremRuntimeRecord> {
    const existing = [...this.runtimes.values()].find((r) =>
      r.tenant_id === input.tenantId && r.machine_id === input.machineId
    );
    const runtime: OnPremRuntimeRecord = {
      tenant_id: input.tenantId,
      id: existing?.id ?? input.runtimeId,
      machine_id: input.machineId,
      hostname: input.hostname,
      os: input.os,
      connector_version: input.connectorVersion,
      status: "online",
      first_seen_at: existing?.first_seen_at ?? new Date(0).toISOString(),
      last_heartbeat: new Date(0).toISOString(),
      last_error: null,
      metadata: input.metadata ?? {},
    };
    this.runtimes.set(key(input.tenantId, runtime.id), runtime);
    return runtime;
  }

  async heartbeat(input: Parameters<RuntimeRegistry["heartbeat"]>[0]): Promise<OnPremRuntimeRecord | null> {
    const current = this.runtimes.get(key(input.tenantId, input.runtimeId));
    if (!current) return null;
    const runtime: OnPremRuntimeRecord = {
      ...current,
      hostname: input.hostname ?? current.hostname,
      os: input.os ?? current.os,
      connector_version: input.connectorVersion ?? current.connector_version,
      status: input.status ?? "online",
      last_heartbeat: new Date(1).toISOString(),
      last_error: input.lastError ?? null,
      metadata: input.metadata ?? current.metadata,
    };
    this.runtimes.set(key(input.tenantId, input.runtimeId), runtime);
    return runtime;
  }

  async replaceAgents(input: Parameters<RuntimeRegistry["replaceAgents"]>[0]): Promise<OnPremRuntimeAgentRecord[]> {
    const records = input.agents.map((agent): OnPremRuntimeAgentRecord => ({
      tenant_id: input.tenantId,
      runtime_id: input.runtimeId,
      agent_id: agent.id,
      label: agent.label ?? null,
      command: agent.command,
      args: agent.args ?? [],
      cwd: agent.cwd ?? null,
      version: agent.version ?? null,
      path: agent.path ?? null,
      available: agent.available !== false,
      last_seen_at: new Date(0).toISOString(),
      metadata: agent.metadata ?? {},
    }));
    this.agents.set(key(input.tenantId, input.runtimeId), records);
    return records;
  }

  async list(input: Parameters<RuntimeRegistry["list"]>[0]): Promise<OnPremRuntimeRecord[]> {
    return [...this.runtimes.values()].filter((r) => r.tenant_id === input.tenantId);
  }

  async get(input: Parameters<RuntimeRegistry["get"]>[0]): Promise<OnPremRuntimeRecord | null> {
    return this.runtimes.get(key(input.tenantId, input.runtimeId)) ?? null;
  }

  async listAgents(input: Parameters<RuntimeRegistry["listAgents"]>[0]): Promise<OnPremRuntimeAgentRecord[]> {
    return this.agents.get(key(input.tenantId, input.runtimeId)) ?? [];
  }

  async enqueueWork(input: Parameters<RuntimeRegistry["enqueueWork"]>[0]): Promise<OnPremRuntimeWorkRecord> {
    const work: OnPremRuntimeWorkRecord = {
      tenant_id: input.tenantId,
      runtime_id: input.runtimeId,
      id: input.workId,
      state: "queued",
      message: input.message,
      result_events: [],
      created_at: new Date(0).toISOString(),
      claimed_at: null,
      completed_at: null,
      error: null,
    };
    this.work.set(workKey(input.tenantId, input.runtimeId, input.workId), work);
    return work;
  }

  async pollWork(input: Parameters<RuntimeRegistry["pollWork"]>[0]): Promise<OnPremRuntimeWorkRecord | null> {
    const next = [...this.work.values()].find((work) =>
      work.tenant_id === input.tenantId &&
      work.runtime_id === input.runtimeId &&
      work.state === "queued"
    );
    if (!next) return null;
    const claimed: OnPremRuntimeWorkRecord = {
      ...next,
      state: "claimed",
      claimed_at: new Date(1).toISOString(),
    };
    this.work.set(workKey(input.tenantId, input.runtimeId, next.id), claimed);
    return claimed;
  }

  async appendWorkEvent(input: Parameters<RuntimeRegistry["appendWorkEvent"]>[0]): Promise<OnPremRuntimeWorkRecord | null> {
    const current = this.work.get(workKey(input.tenantId, input.runtimeId, input.workId));
    if (!current) return null;
    const next = { ...current, result_events: [...current.result_events, input.event] };
    this.work.set(workKey(input.tenantId, input.runtimeId, input.workId), next);
    return next;
  }

  async completeWork(input: Parameters<RuntimeRegistry["completeWork"]>[0]): Promise<OnPremRuntimeWorkRecord | null> {
    const current = this.work.get(workKey(input.tenantId, input.runtimeId, input.workId));
    if (!current) return null;
    const next: OnPremRuntimeWorkRecord = {
      ...current,
      state: input.ok ? "completed" : "failed",
      completed_at: new Date(2).toISOString(),
      error: input.error ?? null,
    };
    this.work.set(workKey(input.tenantId, input.runtimeId, input.workId), next);
    return next;
  }
}

class InMemoryRuntimePairingStore implements RuntimePairingStore {
  codes = new Map<string, {
    userId: string;
    tenantId: string;
    state: string;
    expiresAt: number;
    usedAt: number | null;
  }>();
  tokens = new Map<string, { runtimeId: string; userId: string }>();

  async mintConnectCode(input: Parameters<RuntimePairingStore["mintConnectCode"]>[0]): Promise<void> {
    this.codes.set(input.code, {
      userId: input.userId,
      tenantId: input.tenantId,
      state: input.state,
      expiresAt: input.expiresAt,
      usedAt: null,
    });
  }

  async consumeConnectCode(
    input: Parameters<RuntimePairingStore["consumeConnectCode"]>[0],
  ): ReturnType<RuntimePairingStore["consumeConnectCode"]> {
    const code = this.codes.get(input.code);
    if (!code) return "missing";
    if (code.usedAt !== null) return "used";
    if (code.expiresAt < input.now) return "expired";
    if (code.state !== input.state) return "state_mismatch";
    code.usedAt = input.now;
    return { userId: code.userId, tenantId: code.tenantId };
  }

  async storeRuntimeToken(input: Parameters<RuntimePairingStore["storeRuntimeToken"]>[0]): Promise<void> {
    this.tokens.set(input.tokenHash, {
      runtimeId: input.runtimeId,
      userId: input.userId,
    });
  }

  async authenticateRuntimeToken(
    input: Parameters<RuntimePairingStore["authenticateRuntimeToken"]>[0],
  ): ReturnType<RuntimePairingStore["authenticateRuntimeToken"]> {
    return this.tokens.get(input.tokenHash) ?? null;
  }

  async listMemberships(): ReturnType<RuntimePairingStore["listMemberships"]> {
    return [{ tenantId: "tenant-1", name: "Victor's workspace", role: "owner" }];
  }
}

class InMemoryApiKeyStorage implements ApiKeyStorage {
  records = new Map<string, ApiKeyRecord & { hash: string; prefix: string }>();

  async insert(input: Parameters<ApiKeyStorage["insert"]>[0]): Promise<void> {
    this.records.set(input.hash, {
      ...input.record,
      hash: input.hash,
      prefix: input.prefix,
    });
  }

  async listByTenant(tenantId: string): ReturnType<ApiKeyStorage["listByTenant"]> {
    return [...this.records.values()]
      .filter((record) => record.tenant_id === tenantId)
      .map((record) => ({
        id: record.id,
        name: record.name,
        prefix: record.prefix,
        created_at: record.created_at,
      }));
  }

  async findByHash(hash: string): ReturnType<ApiKeyStorage["findByHash"]> {
    return this.records.get(hash) ?? null;
  }

  async deleteById(tenantId: string, id: string): Promise<boolean> {
    for (const [hash, record] of this.records.entries()) {
      if (record.tenant_id === tenantId && record.id === id) {
        this.records.delete(hash);
        return true;
      }
    }
    return false;
  }
}

function key(tenantId: string, runtimeId: string): string {
  return `${tenantId}:${runtimeId}`;
}

function workKey(tenantId: string, runtimeId: string, workId: string): string {
  return `${tenantId}:${runtimeId}:${workId}`;
}
