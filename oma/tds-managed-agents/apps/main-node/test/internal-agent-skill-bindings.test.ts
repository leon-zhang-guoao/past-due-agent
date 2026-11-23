import { describe, expect, it } from "vitest";
import { spawnInternalSession } from "../../../packages/dreams-pipeline/src/steps.js";
import * as internalAgents from "../src/lib/ask-oma-diagnostic-agent.js";
import { SessionService } from "../../../packages/sessions-store/src/service.js";
import { InMemorySessionRepo } from "../../../packages/sessions-store/src/test-fakes.js";
import { InMemoryKvStore } from "@open-managed-agents/kv-store/adapters/in-memory";

describe("platform-owned Agent snapshots", () => {
  for (const [name, create] of Object.entries(internalAgents)) {
    if (!name.startsWith("create") || !name.endsWith("Agent")) continue;
    it(`${name} can create a Session with production skill validation`, async () => {
      const agent = (create as typeof internalAgents.createAskOmaDocumentBuilderAgent)({ modelId: "model" });
      const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: new InMemoryKvStore() });
      const result = await sessions.create({ tenantId: "test", agentId: agent.id, environmentId: "env", agentSnapshot: agent });
      expect(result.session.agent_snapshot).toEqual(agent);
      expect(agent.skills?.every((skill) => !!skill.version && skill.version !== "latest")).toBe(true);
    });
  }
});

it("retains the Dream observability Session with production snapshot validation", async () => {
  const sessions = new SessionService({ repo: new InMemorySessionRepo(), skillCatalog: new InMemoryKvStore() });
  const sessionId = await spawnInternalSession({
    tenantId: "test", dreamId: "dream-1", services: { sessions } as never,
  }, { id: "dream-1", model: "model", input_memory_store_id: "input" } as never, "output");
  expect(sessionId).toBeTypeOf("string");
  const session = await sessions.get({ tenantId: "test", sessionId: sessionId! });
  expect(session?.agent_snapshot?.skills).toEqual([]);
  expect(session?.agent_snapshot?.tools).toEqual([]);
});
