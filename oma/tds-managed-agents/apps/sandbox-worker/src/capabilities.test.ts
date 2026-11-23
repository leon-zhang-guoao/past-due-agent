import { describe, expect, it } from "vitest";
import { buildWorkerCapabilityReport } from "./capabilities.js";

describe("buildWorkerCapabilityReport", () => {
  it("advertises on-demand output collection for opted-in external workers", () => {
    const report = buildWorkerCapabilityReport({
      OMA_SANDBOX_PROVIDER: "openshell",
      OPENSHELL_HOME_DIR: "/sandbox",
      OPENSHELL_WORKDIR: "/sandbox/project",
      OMA_SESSION_OUTPUT_COLLECTION: "1",
    });

    expect(report.capabilities).toMatchObject({
      sandbox_home_dir: "/sandbox",
      sandbox_work_dir: "/sandbox/project",
      sandbox_skills_dir: "/sandbox/project/.skills",
      session_outputs_mode: "collectable",
      session_outputs_path: "/sandbox/project/outputs",
      memory_mount_mode: "synchronized",
      memory_mount_path_mode: "relative_to_workdir",
    });
    const unsupported = buildWorkerCapabilityReport({ OMA_SANDBOX_PROVIDER: "opensandbox" });
    expect(unsupported.capabilities.session_outputs_mode).toBe("unsupported");
    expect(unsupported.capabilities.session_outputs_path).toBeUndefined();
    const openSandbox = buildWorkerCapabilityReport({ OMA_SANDBOX_PROVIDER: "opensandbox", OPENSANDBOX_WORKDIR: "/sandbox/project", OMA_SESSION_OUTPUT_COLLECTION: "1" });
    expect(openSandbox.capabilities.session_outputs_mode).toBe("collectable");
    expect(openSandbox.capabilities.session_outputs_path).toBe("/sandbox/project/outputs");
    expect(buildWorkerCapabilityReport({ OMA_SANDBOX_PROVIDER: "openshell" }).capabilities.session_outputs_mode).toBe("unsupported");
  });

  it("uses the home directory as the default workspace", () => {
    const report = buildWorkerCapabilityReport({
      OMA_SANDBOX_PROVIDER: "opensandbox",
      OPENSANDBOX_HOME_DIR: "/sandbox",
    });

    expect(report.capabilities.sandbox_work_dir).toBe("/sandbox");
    expect(report.capabilities.sandbox_skills_dir).toBe("/sandbox/.skills");
  });

  it("reports the opt-in OpenShell SDK transport without changing the provider", () => {
    const report = buildWorkerCapabilityReport({
      OMA_SANDBOX_PROVIDER: "openshell",
      OMA_OPENSHELL_BACKEND: "sdk",
      OPENSHELL_GATEWAY_URL: "https://gateway.example.internal",
    });

    expect(report.capabilities).toMatchObject({
      sandbox_provider: "openshell",
      openshell_backend: "sdk",
      openshell_gateway: "https://gateway.example.internal",
    });
  });

  it("publishes the declared image inventory with its runtime fingerprint", () => {
    const manifest = {
      schema_version: 1, profile: "oma-verification", runtimes: ["Node.js 22"],
      tools: ["Playwright Agent CLI"], browser: ["Chromium"], file_formats: ["zip"],
      network_clients: ["ssh", "sftp"], intended_use: ["Web UI E2E"], limitations: ["No native iOS"],
    };
    const env = { OMA_SANDBOX_PROVIDER: "opensandbox", OPENSANDBOX_IMAGE: "oma-verification:0.1" };
    const report = buildWorkerCapabilityReport({ ...env, OMA_IMAGE_CAPABILITIES_JSON: JSON.stringify(manifest) });
    expect(report.capabilities.image_capabilities).toEqual(manifest);
    expect(JSON.parse(Buffer.from(report.header, "base64url").toString()).image_capabilities).toEqual(manifest);
    expect(report.fingerprint).not.toBe(buildWorkerCapabilityReport(env).fingerprint);
    expect(() => buildWorkerCapabilityReport({ ...env, OMA_IMAGE_CAPABILITIES_JSON: '{"token":"secret"}' }))
      .toThrow("schema_version");
  });
});
