import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { unzipSync } from "fflate";
import { isWorkspaceArtifactRelativePath, type BranchBaselineFile } from "@open-managed-agents/http-routes";
import type { NodeSessionArtifactStore } from "./node-session-artifacts.js";

const MAX_FILES = 100;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** Durable, Session-scoped copies of selected outputs used only as branch startup inputs. */
export class NodeSessionBranchBaselineStore {
  private readonly maxFileBytes: number;
  private readonly maxTotalBytes: number;
  private readonly maxFiles: number;
  constructor(private readonly root: string, private readonly artifacts: NodeSessionArtifactStore,
    limits: { maxFiles?: number; maxTotalBytes?: number } = {}) {
    this.maxFileBytes = Math.min(MAX_FILE_BYTES, artifacts.maxBytes);
    this.maxTotalBytes = Math.min(MAX_TOTAL_BYTES, limits.maxTotalBytes ?? MAX_TOTAL_BYTES);
    this.maxFiles = Math.min(MAX_FILES, limits.maxFiles ?? MAX_FILES);
  }

  async snapshot(input: { tenantId: string; sourceSessionId: string; branchSessionId: string; artifactIds: string[] }): Promise<{ artifact_ids: string[] }> {
    if (input.artifactIds.length < 1 || input.artifactIds.length > 10 || new Set(input.artifactIds).size !== input.artifactIds.length) {
      throw new Error("Select between one and 10 unique Session outputs");
    }
    const artifacts = await this.artifacts.list(input.tenantId, input.sourceSessionId);
    const files: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const id of input.artifactIds) {
      const sourceArtifact = artifacts.find((item) => item.id === id);
      if (!sourceArtifact) throw new Error("Selected Session output is missing or expired");
      const snapshot = await this.artifacts.snapshot(input.tenantId, input.sourceSessionId, id,
        (size) => Number.isSafeInteger(size) && size <= this.maxFileBytes);
      if (!snapshot) throw new Error("Selected Session output could not be read or has expired");
      files.push(...normalizeBaselineInput(sourceArtifact.filename, snapshot.bytes, this.maxFiles, this.maxFileBytes, this.maxTotalBytes));
    }
    await this.write(input.tenantId, input.branchSessionId, validateCombinedFiles(files, this.maxFiles, this.maxFileBytes, this.maxTotalBytes));
    return { artifact_ids: input.artifactIds };
  }

  /** Materialize bytes already read through the Saved Artifact use authorization boundary. */
  async snapshotSaved(input: { tenantId: string; branchSessionId: string; artifactId: string; filename: string; bytes: Uint8Array }): Promise<{ artifact_ids: string[] }> {
    const existing = await this.read(input.tenantId, input.branchSessionId);
    const files = validateCombinedFiles([
      ...existing.map(({ path, content }) => ({ path, bytes: Buffer.from(content, "base64") })),
      ...normalizeBaselineInput(input.filename, input.bytes, this.maxFiles, this.maxFileBytes, this.maxTotalBytes),
    ], this.maxFiles, this.maxFileBytes, this.maxTotalBytes);
    await this.write(input.tenantId, input.branchSessionId, files);
    return { artifact_ids: [input.artifactId] };
  }

  /** Snapshot an explicitly selected input for a future clean Session iteration. */
  async snapshotIterationOutput(input: { tenantId: string; sessionId: string; artifactId: string }): Promise<{ artifact_id: string; baseline_id: string }> {
    const source = (await this.artifacts.list(input.tenantId, input.sessionId)).find((item) => item.id === input.artifactId);
    if (!source) throw new Error("Selected Session output is missing or expired");
    const snapshot = await this.artifacts.snapshot(input.tenantId, input.sessionId, input.artifactId,
      (size) => Number.isSafeInteger(size) && size <= this.maxFileBytes);
    if (!snapshot) throw new Error("Selected Session output could not be read or has expired");
    const files = normalizeBaselineInput(source.filename, snapshot.bytes, this.maxFiles, this.maxFileBytes, this.maxTotalBytes);
    const baselineId = await this.writeIteration(input.tenantId, input.sessionId, files);
    return { artifact_id: input.artifactId, baseline_id: baselineId };
  }

  /** Materialize bytes authorized by the Saved Artifact use boundary. */
  async snapshotSavedIteration(input: { tenantId: string; sessionId: string; artifactId: string; filename: string; bytes: Uint8Array }): Promise<{ artifact_id: string; baseline_id: string }> {
    const files = normalizeBaselineInput(input.filename, input.bytes, this.maxFiles, this.maxFileBytes, this.maxTotalBytes);
    const baselineId = await this.writeIteration(input.tenantId, input.sessionId, files);
    return { artifact_id: input.artifactId, baseline_id: baselineId };
  }

  async readIteration(tenantId: string, sessionId: string): Promise<{ baseline_id: string; files: BranchBaselineFile[] } | null> {
    const dir = this.dir(tenantId, sessionId, "iteration-baseline");
    const metadata = await readFile(join(dir, "baseline.json"), "utf8").catch(() => null);
    if (!metadata) return null;
    const parsed = JSON.parse(metadata) as { baseline_id?: unknown };
    if (typeof parsed.baseline_id !== "string" || !parsed.baseline_id) return null;
    return { baseline_id: parsed.baseline_id, files: await this.readFrom(tenantId, sessionId, "iteration-baseline") };
  }

  async read(tenantId: string, sessionId: string): Promise<BranchBaselineFile[]> {
    return this.readFrom(tenantId, sessionId, "branch-baseline");
  }

  private async readFrom(tenantId: string, sessionId: string, namespace: "branch-baseline" | "iteration-baseline"): Promise<BranchBaselineFile[]> {
    const dir = this.dir(tenantId, sessionId, namespace);
    const files: BranchBaselineFile[] = [];
    const visit = async (current: string, prefix = "") => {
      for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) throw new Error("Branch baseline contains an unsafe symbolic link");
        if (entry.isDirectory()) await visit(join(current, entry.name), path);
        else if (entry.isFile()) {
          const bytes = await readFile(join(current, entry.name));
          files.push({ path, content: bytes.toString("base64"), encoding: "base64" });
        }
      }
    };
    await visit(join(dir, "files"));
    return files;
  }

  async remove(tenantId: string, sessionId: string): Promise<void> {
    await rm(this.dir(tenantId, sessionId, "branch-baseline"), { recursive: true, force: true });
  }

  async removeIteration(tenantId: string, sessionId: string): Promise<void> {
    await rm(this.dir(tenantId, sessionId, "iteration-baseline"), { recursive: true, force: true });
  }

  private dir(tenantId: string, sessionId: string, namespace: "branch-baseline" | "iteration-baseline"): string {
    return resolve(this.root, tenantId, sessionId, `.${namespace}`);
  }

  private async write(tenantId: string, sessionId: string, files: Array<{ path: string; bytes: Uint8Array }>): Promise<void> {
    await this.writeTo(tenantId, sessionId, "branch-baseline", files);
  }

  private async writeIteration(tenantId: string, sessionId: string, files: Array<{ path: string; bytes: Uint8Array }>): Promise<string> {
    const baselineId = randomUUID();
    await this.writeTo(tenantId, sessionId, "iteration-baseline", files, { baseline_id: baselineId });
    return baselineId;
  }

  private async writeTo(tenantId: string, sessionId: string, namespace: "branch-baseline" | "iteration-baseline", files: Array<{ path: string; bytes: Uint8Array }>, metadata?: Record<string, unknown>): Promise<void> {
    const dir = this.dir(tenantId, sessionId, namespace);
    const staging = `${dir}.${randomUUID()}.tmp`;
    await rm(staging, { recursive: true, force: true });
    try {
      for (const file of files) {
        if (!isSafeBaselinePath(file.path)) throw new Error("Branch baseline path is unsafe");
        const target = join(staging, "files", file.path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.bytes, { flag: "wx" });
      }
      if (metadata) await writeFile(join(staging, "baseline.json"), JSON.stringify(metadata), { flag: "wx" });
      await mkdir(dirname(dir), { recursive: true });
      await rm(dir, { recursive: true, force: true });
      await rename(staging, dir);
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
  }
}

function extractZip(bytes: Uint8Array, maxFiles: number, maxFileBytes: number, maxTotalBytes: number): Array<{ path: string; bytes: Uint8Array }> {
  if (bytes.length < 22) throw new Error("Selected ZIP project is corrupt");
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (readU32(bytes, i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0 || readU16(bytes, end + 4) !== 0 || readU16(bytes, end + 6) !== 0) throw new Error("Selected ZIP project is corrupt or multi-disk");
  const count = readU16(bytes, end + 10);
  const centralSize = readU32(bytes, end + 12);
  let offset = readU32(bytes, end + 16);
  if (count === 0xffff || centralSize === 0xffffffff || offset === 0xffffffff || count > maxFiles || offset + centralSize > end) {
    throw new Error("ZIP project exceeds configured extraction limits or uses unsupported ZIP64");
  }
  const names = new Set<string>();
  let totalBytes = 0;
  for (let i = 0; i < count; i++) {
    if (readU32(bytes, offset) !== 0x02014b50) throw new Error("Selected ZIP project is corrupt");
    const flags = readU16(bytes, offset + 8);
    const compressed = readU32(bytes, offset + 20);
    const uncompressed = readU32(bytes, offset + 24);
    const nameLength = readU16(bytes, offset + 28);
    const extraLength = readU16(bytes, offset + 30);
    const commentLength = readU16(bytes, offset + 32);
    const externalAttributes = readU32(bytes, offset + 38);
    const recordLength = 46 + nameLength + extraLength + commentLength;
    if (offset + recordLength > end || (flags & 1) !== 0 || compressed === 0xffffffff || uncompressed === 0xffffffff) throw new Error("Selected ZIP project is corrupt or encrypted");
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += recordLength;
    const unixMode = externalAttributes >>> 16;
    if ((unixMode & 0xf000) === 0xa000) throw new Error("ZIP project contains a symbolic link");
    const isDirectory = name.endsWith("/");
    const path = isDirectory ? name.slice(0, -1) : name;
    if (!isSafeBaselinePath(path)) throw new Error("ZIP project contains an unsafe path");
    if (isDirectory) continue;
    if (names.has(path.toLowerCase())) throw new Error("ZIP project contains a duplicate path");
    if (uncompressed > maxFileBytes || (totalBytes += uncompressed) > maxTotalBytes) throw new Error("ZIP project exceeds configured extraction limits");
    names.add(path.toLowerCase());
  }
  if (!count || !names.size) throw new Error("ZIP project contains no files");
  let unzipped: Record<string, Uint8Array>;
  try { unzipped = unzipSync(bytes); } catch { throw new Error("Selected ZIP project is corrupt"); }
  const files = Object.entries(unzipped).filter(([path]) => !path.endsWith("/"));
  if (files.length !== names.size || files.some(([path]) => !names.has(path.toLowerCase()))) throw new Error("ZIP project central directory is inconsistent");
  const result = files.map(([path, content]) => ({ path, bytes: content }));
  if (result.some(({ bytes: content }) => content.length > maxFileBytes) || result.reduce((sum, file) => sum + file.bytes.length, 0) > maxTotalBytes) {
    throw new Error("ZIP project exceeds configured extraction limits");
  }
  return result;
}

function isSafeBaselinePath(path: unknown): path is string {
  return isWorkspaceArtifactRelativePath(path) && path !== "AGENTS.md";
}

/** Shared ZIP-or-file validation for source-output and Saved Artifact readers. */
function normalizeBaselineInput(filename: string, bytes: Uint8Array, maxFiles: number, maxFileBytes: number,
  maxTotalBytes: number): Array<{ path: string; bytes: Uint8Array }> {
  if (/\.zip$/i.test(filename)) return extractZip(bytes, maxFiles, maxFileBytes, maxTotalBytes);
  if (!isSafeBaselinePath(filename) || bytes.byteLength > maxFileBytes || bytes.byteLength > maxTotalBytes) {
    throw new Error("Selected Artifact is unavailable or unsafe for a workspace");
  }
  return [{ path: filename, bytes }];
}

function validateCombinedFiles(files: Array<{ path: string; bytes: Uint8Array }>, maxFiles: number, maxFileBytes: number,
  maxTotalBytes: number): Array<{ path: string; bytes: Uint8Array }> {
  const paths = new Set<string>();
  let total = 0;
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (!isSafeBaselinePath(file.path) || [...paths].some((existing) => key === existing || key.startsWith(`${existing}/`) || existing.startsWith(`${key}/`))) {
      throw new Error("Selected Artifacts contain conflicting or unsafe workspace paths");
    }
    if (file.bytes.byteLength > maxFileBytes || (total += file.bytes.byteLength) > maxTotalBytes) {
      throw new Error("Selected Artifacts exceed configured extraction limits");
    }
    paths.add(key);
  }
  if (files.length > maxFiles) throw new Error("Selected Artifacts exceed configured extraction limits");
  return files;
}

function readU16(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 2 > bytes.length) throw new Error("Selected ZIP project is corrupt");
  return bytes[offset]! | bytes[offset + 1]! << 8;
}

function readU32(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) return -1;
  return (bytes[offset]! | bytes[offset + 1]! << 8 | bytes[offset + 2]! << 16 | bytes[offset + 3]! << 24) >>> 0;
}
