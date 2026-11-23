import { describe, expect, it } from "vitest";
import {
  runtimeCapabilitiesPresentation,
  selectRuntimeReportingWorker,
} from "./environment-runtime-capabilities";

describe("runtimeCapabilitiesPresentation", () => {
  it("summarizes an OpenSandbox worker without exposing its control-plane URL", () => {
    expect(runtimeCapabilitiesPresentation({
      workerStatus: "online",
      capabilities: {
        sandbox_provider: "opensandbox",
        worker_runner: "opensandbox",
        opensandbox_image: "ghcr.io/agent-infra/sandbox:1.11.0",
        opensandbox_url: "https://sandbox.internal.example",
        opensandbox_home_dir: "/sandbox",
        sandbox_work_dir: "/sandbox/workspace",
        sandbox_skills_dir: "/sandbox/workspace/.skills",
        session_outputs_mode: "unsupported",
        memory_mount_mode: "synchronized",
        memory_mount_path_mode: "relative_to_workdir",
      },
    })).toEqual({
      state: "available",
      identity: [
        ["Provider", "opensandbox"],
        ["Image", "ghcr.io/agent-infra/sandbox:1.11.0"],
      ],
      access: [
        ["Home", "/sandbox"],
        ["Workspace", "/sandbox/workspace"],
        ["Skills", "/sandbox/workspace/.skills"],
        ["Session outputs", "Unsupported"],
        ["Memory", "Synchronized"],
        ["Memory path", "Relative to workdir"],
      ],
      policy: [],
      image: null,
    });
  });

  it("marks absent or stale worker capability reports as unknown", () => {
    expect(runtimeCapabilitiesPresentation({ workerStatus: "stale", capabilities: null }))
      .toEqual({ state: "unknown", identity: [], access: [], policy: [], image: null });
  });

  it("retains a stale report and labels its freshness accurately", () => {
    expect(runtimeCapabilitiesPresentation({
      workerStatus: "stale",
      capabilities: { sandbox_provider: "openshell", openshell_image: "ubuntu:22.04" },
    })).toMatchObject({
      state: "stale",
      identity: [["Provider", "openshell"], ["Image", "ubuntu:22.04"]],
    });
  });

  it("prefers an online worker report over an older stale report", () => {
    expect(selectRuntimeReportingWorker([
      { status: "stale" as const, capabilities: { sandbox_provider: "openshell" }, id: "old" },
      { status: "online" as const, capabilities: { sandbox_provider: "opensandbox" }, id: "live" },
    ])?.id).toBe("live");
  });

  it("keeps declared network policy separate from worker-reported runtime facts", () => {
    expect(runtimeCapabilitiesPresentation({
      workerStatus: "online",
      capabilities: { sandbox_provider: "openshell" },
      networking: {
        type: "limited",
        allowed_hosts: ["api.github.com", "registry.npmjs.org"],
        allow_mcp_servers: true,
        allow_package_managers: false,
      },
    }).policy).toEqual([
      ["Network", "Limited to api.github.com, registry.npmjs.org"],
      ["MCP servers", "Allowed"],
      ["Package managers", "Blocked"],
    ]);
  });

  it("presents the declared image tools separately from runtime and policy", () => {
    const image = {
      schema_version: 1, profile: "oma-verification", runtimes: ["Node.js 22"],
      tools: ["Playwright CLI"], browser: ["Chromium"], file_formats: ["zip"],
      network_clients: ["ssh", "sftp"], intended_use: ["Web E2E"], limitations: ["No native iOS"],
    };
    expect(runtimeCapabilitiesPresentation({
      workerStatus: "online", capabilities: { sandbox_provider: "opensandbox", image_capabilities: image },
    }).image).toEqual(image);
  });
});
