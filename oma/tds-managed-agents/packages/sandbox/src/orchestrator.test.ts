import { describe, expect, it, vi } from "vitest";
import { DefaultSandboxOrchestrator } from "./orchestrator";

describe("DefaultSandboxOrchestrator", () => {
  it("applies session environment variables before later sandbox commands", async () => {
    const setEnvVars = vi.fn(async (_env: Record<string, string>) => {});
    const sandbox = { setEnvVars };

    await new DefaultSandboxOrchestrator().provision(sandbox, {
      tenantId: "tenant-1",
      sessionId: "session-1",
      envVars: { API_TOKEN: "secret-value" },
    });

    expect(setEnvVars).toHaveBeenCalledWith({ API_TOKEN: "secret-value" });
  });
});
