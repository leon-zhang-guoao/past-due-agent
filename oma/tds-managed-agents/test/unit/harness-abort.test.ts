import { describe, expect, it } from "vitest";
import { raceWithAbort } from "../../apps/agent/src/harness/shared/abort";

describe("external harness abort backstop", () => {
  it("rejects promptly when an SDK operation ignores the abort signal", async () => {
    const controller = new AbortController();
    const result = raceWithAbort(new Promise<void>(() => {}), controller.signal);
    controller.abort("user.interrupt");

    await expect(result).rejects.toMatchObject({ name: "AbortError", message: "user.interrupt" });
  });
});
