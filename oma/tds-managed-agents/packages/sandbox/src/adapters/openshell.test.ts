import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";

const mockSpawn = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: mockSpawn,
  };
});

import { OpenShellSandbox, openShellSandboxExecArgs } from "./openshell.js";

describe("OpenShellSandbox CLI arguments", () => {
  it("passes the sandbox id as an exec option instead of a command argument", () => {
    expect(openShellSandboxExecArgs("oma-sess-k1q2gvxfyorkmj2r-g1", ["sh", "-c", "python --version"]))
      .toEqual([
        "sandbox",
        "exec",
        "--name",
        "oma-sess-k1q2gvxfyorkmj2r-g1",
        "--",
        "sh",
        "-c",
        "python --version",
      ]);
  });

  it("selects a configured non-local gateway for exec", () => {
    expect(openShellSandboxExecArgs(
      "oma-sess-k1q2gvxfyorkmj2r-g1",
      ["sh", "-c", "python --version"],
      "https://openshell.example.internal",
    )).toEqual([
      "sandbox",
      "exec",
      "-g",
      "https://openshell.example.internal",
      "--name",
      "oma-sess-k1q2gvxfyorkmj2r-g1",
      "--",
      "sh",
      "-c",
      "python --version",
    ]);
  });

  it("writes binary file content through stdin as base64", async () => {
    let stdinPayload = "";
    mockSpawn.mockImplementationOnce(() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: PassThrough;
        stderr: PassThrough;
        stdin: { end(input: string): void };
      };
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = {
        end(input: string) {
          stdinPayload = input;
          queueMicrotask(() => child.emit("close", 0, null));
        },
      };
      return child;
    });

    const sandbox = new OpenShellSandbox({
      name: "oma-sess-k1q2gvxfyorkmj2r-g1",
      gateway: "local",
      image: "ant-worker:1.9.2",
    });

    const bytes = new Uint8Array([0, 255, 65, 66]);
    await sandbox.writeFileBytes("/home/user/.skills/demo/blob.bin", bytes);

    expect(mockSpawn).toHaveBeenCalledWith(
      "openshell",
      [
        "sandbox",
        "exec",
        "--name",
        "oma-sess-k1q2gvxfyorkmj2r-g1",
        "--",
        "sh",
        "-c",
        "mkdir -p \"$(dirname '/home/user/.skills/demo/blob.bin')\" && base64 -d > '/home/user/.skills/demo/blob.bin'",
      ],
      expect.objectContaining({ stdio: ["pipe", "pipe", "pipe"] }),
    );
    expect(stdinPayload).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("defaults to the OpenShell sandbox user's home", () => {
    const sandbox = new OpenShellSandbox({
      name: "oma-sess-k1q2gvxfyorkmj2r-g1",
      gateway: "local",
      image: "ant-worker:1.9.2",
    });

    expect(sandbox.getHomeDir()).toBe("/sandbox");
  });
});
