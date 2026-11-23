import { describe, expect, it, vi } from "vitest";
import {
  OpenShellSdkManagedSandboxProvider,
  createOpenShellSdkManagedSandboxProvider,
  type OpenShellSdkClient,
} from "./openshell-sdk-provider.js";

describe("OpenShellSdkManagedSandboxProvider", () => {
  it("creates, reconnects, executes, and deletes a durable SDK sandbox", async () => {
    const client = fakeClient();
    client.get.mockRejectedValueOnce(new Error("[not_found] sandbox is gone"));
    const provider = new OpenShellSdkManagedSandboxProvider({
      client: async () => client,
      image: "ant-worker:1.9.2",
      homeDir: "/sandbox",
      workdir: "/sandbox/project",
      readyTimeoutSeconds: 30,
    });
    const scope = {
      tenantId: "tenant-1",
      environmentId: "env-1",
      sessionId: "Session_One",
    };

    const created = await provider.create({ ...scope, generation: 2 });

    expect(created.handle).toEqual({
      provider: "openshell",
      sandbox_id: "oma-session-one-g2",
      generation: 2,
      metadata: { openshell_backend: "sdk" },
    });
    expect(client.create).toHaveBeenCalledWith({
      name: "oma-session-one-g2",
      image: "ant-worker:1.9.2",
      command: ["sh", "-c", "sleep infinity"],
      labels: {
        "oma.environment_id": "env-1",
        "oma.session_id": "Session_One",
      },
    });
    expect(client.waitReady).toHaveBeenCalledWith("oma-session-one-g2", 30, undefined);
    expect(client.exec).toHaveBeenCalledWith(
      "oma-session-one-g2",
      ["sh", "-c", "cd '/sandbox/project' 2>/dev/null; mkdir -p '/sandbox/project'"],
      expect.objectContaining({ timeoutSecs: 120 }),
    );

    await created.executor.writeFileBytes!("/workspace/out.bin", new Uint8Array([0, 255]));
    expect(client.exec).toHaveBeenLastCalledWith(
      "oma-session-one-g2",
      ["sh", "-c", "mkdir -p \"$(dirname '/sandbox/project/out.bin')\" && base64 -d > '/sandbox/project/out.bin'"],
      expect.objectContaining({ stdin: Buffer.from("AP8=", "utf8") }),
    );

    await provider.attach({ ...scope, handle: created.handle });
    expect(client.get).toHaveBeenCalledWith("oma-session-one-g2");
    await provider.destroy({ ...scope, handle: created.handle });
    expect(client.delete).toHaveBeenCalledWith("oma-session-one-g2");
    expect(client.waitDeleted).toHaveBeenCalledWith("oma-session-one-g2", 30, undefined);
  });

  it("reports a missing SDK sandbox without treating gateway failures as missing", async () => {
    const client = fakeClient();
    client.get.mockRejectedValueOnce(new Error("[not_found] sandbox is gone"));
    const provider = new OpenShellSdkManagedSandboxProvider({
      client: async () => client,
      image: "ubuntu:22.04",
      homeDir: "/sandbox",
      workdir: "/sandbox",
      readyTimeoutSeconds: 30,
    });

    await expect(provider.health({
      tenantId: "tenant-1", environmentId: "env-1", sessionId: "s-1",
      handle: { provider: "openshell", sandbox_id: "missing", generation: 1 },
    })).resolves.toEqual({ status: "missing" });
  });

  it("refuses to silently omit the legacy CLI policy file in SDK mode", () => {
    expect(() => createOpenShellSdkManagedSandboxProvider({
      OPENSHELL_GATEWAY_URL: "https://gateway.example.internal",
      OPENSHELL_POLICY: "/etc/oma/policies/base.yaml",
    })).toThrow("cannot be silently ignored");
  });
});

function fakeClient(): OpenShellSdkClient & {
  create: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
  waitReady: ReturnType<typeof vi.fn>;
  waitDeleted: ReturnType<typeof vi.fn>;
  exec: ReturnType<typeof vi.fn>;
} {
  return {
    create: vi.fn(async ({ name }: { name: string }) => ({
      id: name, name, phase: "ready" as const, labels: {}, resourceVersion: "1",
    })),
    get: vi.fn(async (name: string) => ({
      id: name, name, phase: "ready" as const, labels: {}, resourceVersion: "1",
    })),
    delete: vi.fn(async () => true),
    waitReady: vi.fn(async (name: string) => ({
      id: name, name, phase: "ready" as const, labels: {}, resourceVersion: "1",
    })),
    waitDeleted: vi.fn(async () => {}),
    exec: vi.fn(async () => ({ exitCode: 0, stdout: Buffer.from(""), stderr: Buffer.from("") })),
  };
}
