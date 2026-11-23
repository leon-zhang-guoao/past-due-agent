import { describe, expect, it } from "vitest";
import { raceWithAbort } from "../../apps/agent/src/harness/acp-proxy-loop";

describe("AcpProxyHarness stop behavior", () => {
  it("does not wait for a remote ACP terminal frame after the session is interrupted", async () => {
    const controller = new AbortController();
    const neverCompletes = new Promise<never>(() => {});
    const pending = raceWithAbort(neverCompletes, controller.signal);

    controller.abort("user.interrupt");

    await expect(pending).rejects.toThrow("ACP turn interrupted");
  });
});
