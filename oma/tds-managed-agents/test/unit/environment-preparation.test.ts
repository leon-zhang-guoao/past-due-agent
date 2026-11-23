import { describe, expect, it, vi } from "vitest";
import { prepareEnvironment } from "../../apps/agent/src/runtime/setup-on-warmup";

describe("prepareEnvironment", () => {
  it("installs declared packages and activates the environment for ordinary commands", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/local/bin:/usr/bin");
    const setEnvVars = vi.fn().mockResolvedValue(undefined);

    const result = await prepareEnvironment(
      { exec, setEnvVars }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    );

    expect(result).toMatchObject({ status: "ready", path: "fresh" });
    expect(exec.mock.calls[0]?.[0]).toContain("uv venv '/sandbox/.venv'");
    expect(exec.mock.calls[0]?.[0]).toContain("uv pip install --python '/sandbox/.venv/bin/python' -q 'requests'");
    expect(setEnvVars).toHaveBeenCalledWith(expect.objectContaining({
      PATH: "/sandbox/.venv/bin:/sandbox/.npm-global/bin:/sandbox/.cargo/bin:/sandbox/.go/bin:/usr/local/bin:/usr/bin",
      OMA_ENV_ROOT: "/sandbox",
    }));
  });

  it("sends preparation as a single shell command for newline-rejecting executors", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/bin");

    await prepareEnvironment(
      { exec }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    );

    expect(exec.mock.calls[0]?.[0]).not.toContain("\n");
    expect(exec.mock.calls[0]?.[0]).not.toContain("\r");
  });

  it("rejects line breaks in declared dependency inputs before invoking the sandbox", async () => {
    const exec = vi.fn();

    await expect(prepareEnvironment(
      { exec }, { pip: ["requests\r\nmalformed"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "degraded", error: expect.stringContaining("does not permit") });

    expect(exec).not.toHaveBeenCalled();
  });

  it("includes a stdlib venv and pip fallback when uv is unavailable", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/bin");
    await expect(prepareEnvironment(
      { exec }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "ready" });
    expect(exec.mock.calls[0]?.[0]).toContain("command -v python3 || command -v python");
    expect(exec.mock.calls[0]?.[0]).toContain("-m venv '/sandbox/.venv'");
    expect(exec.mock.calls[0]?.[0]).toContain("'/sandbox/.venv/bin/python' -m pip install -q 'requests'");
  });

  it("falls back to an isolated pip target when Python lacks the venv module", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/bin");
    const setEnvVars = vi.fn().mockResolvedValue(undefined);

    await expect(prepareEnvironment(
      { exec, setEnvVars }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "ready" });

    expect(exec.mock.calls[0]?.[0]).toContain("if \"$PYTHON\" -m venv '/sandbox/.venv'; then");
    expect(exec.mock.calls[0]?.[0]).toContain("\"$PYTHON\" -m pip install -q --target '/sandbox/.python-packages' 'requests'");
    expect(setEnvVars).toHaveBeenCalledWith(expect.objectContaining({
      PYTHONPATH: "/sandbox/.python-packages",
    }));
  });
  it("does not alter command execution for environments without packages", async () => {
    const exec = vi.fn();
    const setEnvVars = vi.fn();
    await expect(prepareEnvironment({ exec, setEnvVars }, undefined, { workspaceRoot: "/sandbox" }))
      .resolves.toEqual({ status: "ready", path: "not_required", durationMs: 0 });
    expect(exec).not.toHaveBeenCalled();
    expect(setEnvVars).not.toHaveBeenCalled();
  });

  it("installs an explicitly declared requirements file and runs its healthcheck", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("");

    await expect(prepareEnvironment(
      { exec }, undefined,
      {
        workspaceRoot: "/sandbox",
        pipRequirementsFiles: ["/sandbox/.skills/reporting/requirements.txt"],
        healthchecks: ["python -c 'import requests'"],
      },
    )).resolves.toMatchObject({ status: "ready" });

    expect(exec.mock.calls[0]?.[0]).toContain("-r '/sandbox/.skills/reporting/requirements.txt'");
    expect(exec.mock.calls[1]?.[0]).toBe(
      "set -e; export PATH='/sandbox/.venv/bin:/sandbox/.npm-global/bin:/sandbox/.cargo/bin:/sandbox/.go/bin':$PATH; export PYTHONPATH='/sandbox/.python-packages':$PYTHONPATH; python -c 'import requests'",
    );
  });

  it("reports installation, activation, and healthcheck progress to the session layer", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/bin")
      .mockResolvedValueOnce("");
    const progress: unknown[] = [];

    await expect(prepareEnvironment(
      { exec, setEnvVars: vi.fn().mockResolvedValue(undefined) },
      undefined,
      {
        workspaceRoot: "/sandbox",
        pipRequirementsFiles: ["/sandbox/.skills/reporting/requirements.txt"],
        healthchecks: ["python -c 'import requests'"],
        onProgress: (event) => progress.push(event),
      },
    )).resolves.toMatchObject({ status: "ready" });

    expect(progress).toEqual([
      { phase: "install_dependencies", status: "running" },
      { phase: "install_dependencies", status: "completed" },
      { phase: "activate_environment", status: "running" },
      { phase: "activate_environment", status: "completed" },
      { phase: "run_healthcheck", status: "running" },
      { phase: "run_healthcheck", status: "completed" },
      { phase: "ready", status: "completed" },
    ]);
  });

  it("runs an explicit healthcheck even when it declares no packages", async () => {
    const exec = vi.fn().mockResolvedValueOnce("").mockResolvedValueOnce("");

    await expect(prepareEnvironment(
      { exec }, undefined,
      { workspaceRoot: "/sandbox", healthchecks: ["python -c 'import json'"] },
    )).resolves.toMatchObject({ status: "ready", path: "fresh" });

    expect(exec.mock.calls[1]?.[0]).toContain("python -c 'import json'");
  });

  it("returns degraded without activation when installation fails", async () => {
    const exec = vi.fn().mockResolvedValue("pip failed\n[exit exit=1]");
    const setEnvVars = vi.fn();

    await expect(prepareEnvironment(
      { exec, setEnvVars }, { pip: ["missing-package"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "degraded", error: expect.stringContaining("exit=1") });
    expect(setEnvVars).not.toHaveBeenCalled();
  });

  it("returns degraded when the local sandbox cannot start a command", async () => {
    const exec = vi.fn().mockResolvedValue("[error: spawn failed]");
    const setEnvVars = vi.fn();

    await expect(prepareEnvironment(
      { exec, setEnvVars }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "degraded", error: expect.stringContaining("exit=1") });
    expect(setEnvVars).not.toHaveBeenCalled();
  });

  it("returns degraded when the local sandbox command is terminated", async () => {
    const exec = vi.fn().mockResolvedValue("[exit signal=SIGTERM]");

    await expect(prepareEnvironment(
      { exec }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "degraded", error: expect.stringContaining("exit=1") });
  });

  it("returns degraded instead of blocking the session when activation throws", async () => {
    const exec = vi.fn()
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce("/usr/bin");
    const setEnvVars = vi.fn().mockRejectedValue(new Error("environment mutation denied"));

    await expect(prepareEnvironment(
      { exec, setEnvVars }, { pip: ["requests"] }, { workspaceRoot: "/sandbox" },
    )).resolves.toMatchObject({ status: "degraded", error: "environment mutation denied" });
  });
});
