import { describe, expect, it, vi } from "vitest";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DefaultSandboxOrchestrator } from "@open-managed-agents/sandbox/orchestrator";
import { LocalSubprocessSandbox } from "@open-managed-agents/sandbox/adapters/local-subprocess";
import { hasIterationBaselineMarker, materializeIterationBaseline } from "../src/lib/node-session-branch-mounter.js";
import { clearLocalIterationWorkspace, iterationBaselineAction, shouldRestoreWorkspaceBackupForIterationBaseline } from "../src/lib/node-session-iteration-baseline-policy.js";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts.js";
import { NodeSessionBranchBaselineStore } from "../src/lib/node-session-branch-baseline.js";

describe("same-Session iteration baseline provisioning policy", () => {
  it("starts a clean local generation, remounts outputs, and preserves work on warm recovery", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-iteration-policy-"));
    const workdir = join(root, "sandbox");
    const outputsRoot = join(root, "outputs");
    try {
      const artifacts = new NodeSessionArtifactStore(root);
      const baselineStore = new NodeSessionBranchBaselineStore(root, artifacts);
      const selected = await baselineStore.snapshotSavedIteration({ tenantId: "tenant", sessionId: "session", artifactId: "saved", filename: "project/main.py", bytes: new TextEncoder().encode("selected version") });
      const pending = await baselineStore.readIteration("tenant", "session");
      expect(pending?.baseline_id).toBe(selected.baseline_id);
      const baselineId = selected.baseline_id;
      const files = pending!.files;
      const sandbox = new LocalSubprocessSandbox({ workdir, outputsRoot });
      sandbox.mountSessionOutputs = async ({ tenantId, sessionId }) => {
        const target = join(outputsRoot, tenantId, sessionId);
        const mountPath = join(workdir, ".mnt/session/outputs");
        await mkdir(target, { recursive: true });
        await mkdir(join(workdir, ".mnt/session"), { recursive: true });
        await symlink(target, mountPath, "dir");
      };
      await writeFile(join(workdir, "stale.txt"), "old sandbox files");
      expect(shouldRestoreWorkspaceBackupForIterationBaseline({ baselinePending: true, sandboxAbsent: true })).toBe(false);
      expect(await clearLocalIterationWorkspace({ sandbox, workdir, baselinePending: true, sandboxAbsent: true })).toBe(true);
      await expect(readFile(join(workdir, "stale.txt"))).rejects.toMatchObject({ code: "ENOENT" });

      const backupService = {
        latest: vi.fn(async () => ({ provider: "local", checkpoint_id: "checkpoint", created_at: "2026-01-01T00:00:00.000Z" })),
        restore: vi.fn(async () => ({ ok: true })),
      };
      const orchestrator = new DefaultSandboxOrchestrator({ backups: backupService as never });
      await orchestrator.provision(sandbox, {
        tenantId: "tenant", sessionId: "session", environmentId: "env", mountOutputs: true,
        backup: { restoreOnWarm: shouldRestoreWorkspaceBackupForIterationBaseline({ baselinePending: true, sandboxAbsent: true }) },
      });
      expect(backupService.latest).not.toHaveBeenCalled();
      expect((await lstat(join(workdir, ".mnt/session/outputs"))).isSymbolicLink()).toBe(true);
      await materializeIterationBaseline(sandbox, baselineId, files);
      await writeFile(join(workdir, "project/main.py"), "agent edits");

      const markerApplied = await hasIterationBaselineMarker(sandbox, baselineId);
      expect(shouldRestoreWorkspaceBackupForIterationBaseline({ baselinePending: true, sandboxAbsent: false })).toBe(true);
      expect(iterationBaselineAction({ sandboxAbsent: false, markerApplied })).toBe("skip_already_applied");
      await orchestrator.provision(sandbox, {
        tenantId: "tenant", sessionId: "session", environmentId: "env", mountOutputs: true,
        backup: { restoreOnWarm: shouldRestoreWorkspaceBackupForIterationBaseline({ baselinePending: true, sandboxAbsent: false }) },
      });
      expect(backupService.latest).toHaveBeenCalledOnce();
      expect(backupService.restore).toHaveBeenCalledOnce();
      if (iterationBaselineAction({ sandboxAbsent: false, markerApplied }) === "skip_already_applied") {
        await baselineStore.removeIteration("tenant", "session");
      }
      expect(await readFile(join(workdir, "project/main.py"), "utf8")).toBe("agent edits");
      expect((await lstat(join(workdir, ".mnt/session/outputs"))).isSymbolicLink()).toBe(true);
      expect(await baselineStore.readIteration("tenant", "session")).toBeNull();
      expect(iterationBaselineAction({ sandboxAbsent: false, markerApplied: false })).toBe("reject_existing_workspace");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not clear or apply a pending baseline in a live local workspace", async () => {
    const root = await mkdtemp(join(tmpdir(), "oma-iteration-live-"));
    try {
      const workdir = join(root, "sandbox");
      const sandbox = new LocalSubprocessSandbox({ workdir });
      await writeFile(join(workdir, "work.txt"), "in progress");
      expect(shouldRestoreWorkspaceBackupForIterationBaseline({ baselinePending: true, sandboxAbsent: false })).toBe(true);
      expect(await clearLocalIterationWorkspace({ sandbox, workdir, baselinePending: true, sandboxAbsent: false })).toBe(false);
      expect(iterationBaselineAction({ sandboxAbsent: false, markerApplied: false })).toBe("reject_existing_workspace");
      expect(await readFile(join(workdir, "work.txt"), "utf8")).toBe("in progress");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
