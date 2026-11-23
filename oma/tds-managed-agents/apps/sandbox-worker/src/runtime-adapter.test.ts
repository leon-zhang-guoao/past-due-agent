import { describe, expect, it } from "vitest";
import {
  openshellAdapter,
  requiredOpenShellBackend,
  requiredProvider,
  resolveSandboxRuntimeAdapter,
} from "./runtime-adapter.js";

describe("sandbox runtime adapter registry", () => {
  it("uses the canonical provider setting and preserves the SANDBOX_PROVIDER alias", () => {
    expect(requiredProvider({ OMA_SANDBOX_PROVIDER: "OpenSandbox" })).toBe("opensandbox");
    expect(requiredProvider({ SANDBOX_PROVIDER: "openshell" })).toBe("openshell");
    expect(resolveSandboxRuntimeAdapter({ OMA_SANDBOX_PROVIDER: "openshell" }).provider).toBe("openshell");
  });

  it("fails closed for conflicting or unsupported provider configuration", () => {
    expect(() => requiredProvider({
      OMA_SANDBOX_PROVIDER: "openshell",
      SANDBOX_PROVIDER: "opensandbox",
    })).toThrow("conflicts");
    expect(() => resolveSandboxRuntimeAdapter({ OMA_SANDBOX_PROVIDER: "daytona" })).toThrow("not supported");
  });

  it("keeps the existing OpenShell CLI backend as the default", () => {
    expect(requiredOpenShellBackend({})).toBe("cli");
    expect(requiredOpenShellBackend({ OMA_SANDBOX_PROVIDER: "openshell" })).toBe("cli");
    expect(requiredOpenShellBackend({ OMA_OPENSHELL_BACKEND: "CLI" })).toBe("cli");
  });

  it("accepts the SDK backend flag without changing provider selection", () => {
    expect(requiredOpenShellBackend({ OMA_OPENSHELL_BACKEND: "sdk" })).toBe("sdk");
    expect(resolveSandboxRuntimeAdapter({
      OMA_SANDBOX_PROVIDER: "openshell",
      OMA_OPENSHELL_BACKEND: "sdk",
    }).provider).toBe("openshell");
  });

  it("fails closed for an unknown OpenShell backend", () => {
    expect(() => requiredOpenShellBackend({ OMA_OPENSHELL_BACKEND: "unknown" }))
      .toThrow("OMA_OPENSHELL_BACKEND=unknown is invalid");
  });

  it("constructs the SDK runner instead of silently falling back to the CLI", () => {
    expect(() => openshellAdapter.createRunner({
      env: {
        OMA_OPENSHELL_BACKEND: "sdk",
        OPENSHELL_GATEWAY_URL: "https://gateway.example.internal",
      },
      worker: {
        baseUrl: "https://oma.example.internal",
        environmentId: "env-1",
        environmentKey: "key",
        workerName: "worker-1",
        workerId: "worker-1:1",
      },
    })).not.toThrow();
  });
});
