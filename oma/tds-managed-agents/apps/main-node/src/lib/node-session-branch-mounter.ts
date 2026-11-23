import type { SandboxExecutor, SandboxFileWrite } from "@open-managed-agents/sandbox";
import { isWorkspaceArtifactRelativePath } from "@open-managed-agents/http-routes";
import { join } from "node:path";

const BRANCH_BASELINE_MARKER = ".oma-branch-baseline-applied";
const BRANCH_WRITE_BATCH_MAX_FILES = 32;
const BRANCH_WRITE_BATCH_MAX_BYTES = 4 * 1024 * 1024;

/** Materialize the selected baseline before an Agent turn, once per sandbox workspace. */
export async function materializeBranchBaseline(
  sandbox: SandboxExecutor,
  baseline: Array<{ path: string; content: string; encoding: "base64" }>,
): Promise<void> {
  return materializeBaseline(sandbox, baseline, BRANCH_BASELINE_MARKER);
}

/** Apply a queued same-Session input once; its marker survives warm recovery. */
export async function materializeIterationBaseline(
  sandbox: SandboxExecutor,
  baselineId: string,
  baseline: Array<{ path: string; content: string; encoding: "base64" }>,
): Promise<void> {
  if (!/^[a-f0-9-]{36}$/i.test(baselineId)) throw new Error("Iteration baseline identity is invalid");
  return materializeBaseline(sandbox, baseline, `.oma-iteration-baseline-${baselineId}.applied`);
}

export async function hasIterationBaselineMarker(sandbox: SandboxExecutor, baselineId: string): Promise<boolean> {
  if (!/^[a-f0-9-]{36}$/i.test(baselineId)) return false;
  const marker = join(sandbox.getHomeDir?.() || "/workspace", `.oma-iteration-baseline-${baselineId}.applied`);
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const result = sandbox.execChecked
    ? await sandbox.execChecked(`if [ -f ${quote(marker)} ]; then printf applied; else printf missing; fi`, { timeoutMs: 30_000 })
    : await sandbox.exec(`if [ -f ${quote(marker)} ]; then printf applied; else printf missing; fi`, 30_000);
  return result.trim().endsWith("applied");
}

async function materializeBaseline(
  sandbox: SandboxExecutor,
  baseline: Array<{ path: string; content: string; encoding: "base64" }>,
  markerName: string,
): Promise<void> {
  const workspace = sandbox.getHomeDir?.() || "/workspace";
  const marker = join(workspace, markerName);
  const paths = new Set<string>();
  const files: SandboxFileWrite[] = baseline.map((file) => {
    if (!isWorkspaceArtifactRelativePath(file.path) || file.path === "AGENTS.md" || paths.has(file.path.toLowerCase())) {
      throw new Error("Session Branch baseline contains an unsafe or duplicate path");
    }
    paths.add(file.path.toLowerCase());
    return { path: join(workspace, file.path), bytes: new Uint8Array(Buffer.from(file.content, "base64")) };
  });
  if (!files.length) throw new Error("Selected Session Branch baseline is empty");
  const run = async (command: string) => {
    if (sandbox.execChecked) return sandbox.execChecked(command, { timeoutMs: 30_000 });
    return sandbox.exec(command, 30_000);
  };
  const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
  const state = await run(`if [ -f ${quote(marker)} ]; then printf applied; else printf missing; fi`);
  if (state.trim().endsWith("applied")) return;

  const directories = [...new Set(files.map((file) => {
    const index = file.path.lastIndexOf("/");
    return index < 0 ? null : join(workspace, file.path.slice(0, index));
  }).filter((path): path is string => Boolean(path)))];
  const commands = directories.map((path) => `mkdir -p -- ${quote(path)}`);
  if (commands.length) await run(commands.join(" && "));
  const written: string[] = [];
  const writeBatch = async (batch: SandboxFileWrite[]) => {
    if (!batch.length) return;
    written.push(...batch.map((file) => file.path));
    if (sandbox.writeFilesBytes) await sandbox.writeFilesBytes(batch);
    else {
      if (!sandbox.writeFileBytes) throw new Error("Sandbox provider does not support binary-safe branch inputs");
      for (const file of batch) await sandbox.writeFileBytes(file.path, file.bytes);
    }
  };
  try {
    let batch: SandboxFileWrite[] = [];
    let batchBytes = 0;
    for (const file of files) {
      if (file.bytes.length > BRANCH_WRITE_BATCH_MAX_BYTES) {
        await writeBatch(batch);
        batch = [];
        batchBytes = 0;
        await writeBatch([file]);
      } else {
        if (batch.length >= BRANCH_WRITE_BATCH_MAX_FILES || batchBytes + file.bytes.length > BRANCH_WRITE_BATCH_MAX_BYTES) {
          await writeBatch(batch);
          batch = [];
          batchBytes = 0;
        }
        batch.push(file);
        batchBytes += file.bytes.length;
      }
    }
    await writeBatch(batch);
    if (!sandbox.writeFileBytes) throw new Error("Sandbox provider does not support binary-safe branch inputs");
    await sandbox.writeFileBytes(marker, new TextEncoder().encode("applied\n"));
  } catch (error) {
    if (written.length) await run(`rm -f -- ${[...written, marker].map(quote).join(" ")}`).catch(() => undefined);
    throw error;
  }
}
