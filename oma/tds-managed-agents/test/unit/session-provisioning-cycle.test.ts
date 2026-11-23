import { describe, expect, it } from "vitest";
import { deriveProvisioningCycle } from "../../apps/main-node/src/registry";

describe("deriveProvisioningCycle", () => {
  it("numbers a later sandbox rebuild and identifies it as session restoration", () => {
    expect(deriveProvisioningCycle([
      { type: "session.provisioning_started", attempt: 1, phase: "acquire_sandbox" },
      { type: "session.provisioning_completed", attempt: 1, phase: "ready" },
    ] as never[])).toEqual({ attempt: 2, restoring: true });
  });
});
