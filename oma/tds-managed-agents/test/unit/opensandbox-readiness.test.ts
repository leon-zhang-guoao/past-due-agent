import { describe, expect, it, vi } from "vitest";
import { waitForOpenSandboxConnection } from "../../apps/sandbox-worker/src/opensandbox-session-runner";

describe("OpenSandbox readiness", () => {
  it("retries a newly-created sandbox until its connection is ready", async () => {
    const connect = vi.fn()
      .mockRejectedValueOnce(new Error("sandbox is still creating"))
      .mockRejectedValueOnce(new Error("sandbox is still creating"))
      .mockResolvedValue({ sandboxId: "osbx_123" });

    await expect(waitForOpenSandboxConnection(connect, { attempts: 3, delayMs: 0 }))
      .resolves.toEqual({ sandboxId: "osbx_123" });
    expect(connect).toHaveBeenCalledTimes(3);
  });
});
