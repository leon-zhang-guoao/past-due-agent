import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";

export type IterationBaselineAction = "apply" | "skip_already_applied" | "reject_existing_workspace";

/** A queued baseline uses a clean workspace only when the prior sandbox is absent. */
export function shouldRestoreWorkspaceBackupForIterationBaseline(input: {
  baselinePending: boolean;
  sandboxAbsent: boolean;
}): boolean {
  return !(input.baselinePending && input.sandboxAbsent);
}

/** Existing workspaces are safe only when this exact baseline was already applied there. */
export function iterationBaselineAction(input: {
  sandboxAbsent: boolean;
  markerApplied: boolean;
}): IterationBaselineAction {
  if (input.markerApplied) return "skip_already_applied";
  return input.sandboxAbsent ? "apply" : "reject_existing_workspace";
}

/** Local providers reuse a host directory; clear it before runtime mounts are installed. */
export async function clearLocalIterationWorkspace(input: {
  sandbox: SandboxExecutor;
  workdir: string;
  baselinePending: boolean;
  sandboxAbsent: boolean;
}): Promise<boolean> {
  const homeDir = input.sandbox.getHomeDir?.();
  if (!input.baselinePending || !input.sandboxAbsent || !homeDir || resolve(homeDir) !== resolve(input.workdir)) return false;
  await rm(input.workdir, { recursive: true, force: true });
  return true;
}
