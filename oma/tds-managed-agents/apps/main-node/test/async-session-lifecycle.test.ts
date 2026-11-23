import { describe, expect, it } from "vitest";
import { EnvironmentWorkService } from "@open-managed-agents/execution-plane";
import {
  InMemoryEnvironmentWorkRepo,
  SequentialIds,
  SequentialSecrets,
} from "@open-managed-agents/execution-plane/test-fakes";
import { buildNodeAsyncExecutionHooks } from "../src/lib/node-async-execution-hooks.js";

describe("node async execution hooks", () => {
  it("enqueues after session bootstrap, coalesces events, and fences interrupts", async () => {
    const work = new EnvironmentWorkService({
      repo: new InMemoryEnvironmentWorkRepo(),
      ids: new SequentialIds(),
      secrets: new SequentialSecrets(),
    });
    const hooks = buildNodeAsyncExecutionHooks(work);
    const session = {
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "session-1",
    };

    const first = await hooks.onSessionReady(session);
    const same = await hooks.onEventAccepted({
      ...session,
      eventType: "user.message",
    });
    expect(same?.id).toBe(first.id);

    const stopped = await hooks.onEventAccepted({
      ...session,
      eventType: "user.interrupt",
    });
    expect(stopped?.state).toBe("stopped");

    const resumed = await hooks.onEventAccepted({
      ...session,
      eventType: "user.message",
    });
    expect(resumed?.id).toBe("work-3");

    const deleted = await hooks.onSessionDeleting(session);
    expect(deleted?.state).toBe("stopped");
  });
});
