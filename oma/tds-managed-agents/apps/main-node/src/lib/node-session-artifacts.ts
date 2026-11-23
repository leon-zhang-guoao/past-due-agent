import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { CollectedSessionArtifact } from "@open-managed-agents/http-routes";

import type { ArtifactBundleManifest } from "@open-managed-agents/api-types";
import { validateTransferBundle } from "./node-artifact-bundles.js";

const CHUNK_BYTES = 64 * 1024;
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const DEFAULT_TTL_MS = 72 * 60 * 60 * 1000;

interface Scope { tenantId: string; sessionId: string; environmentId: string; workId: string; generation: number; sandboxId: string }
interface Start extends Scope { relativePath: string; size: number; sha256: string; bundlePlan?: string; bundle?: unknown }
interface Stage { scope: Scope; relativePath: string; size: number; sha256: string; bundle?: ArtifactBundleManifest }
interface ArtifactFile extends CollectedSessionArtifact { tenant_id: string; session_id: string; environment_id: string; sandbox_id: string; expires_at: string }

/** The only publishing boundary for external Session bytes. A part file is never listed or downloadable. */
export class NodeSessionArtifactStore {
  readonly maxBytes: number;
  constructor(private readonly outputsRoot: string, opts: { maxBytes?: number; ttlMs?: number } = {}) {
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isSafeInteger(this.maxBytes) || this.maxBytes < 1 || !Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1) {
      throw new Error("Invalid Session artifact limits");
    }
  }
  private readonly ttlMs: number;

  private dir(scope: Pick<Scope, "tenantId" | "sessionId">): string {
    return resolve(this.outputsRoot, scope.tenantId, scope.sessionId, ".artifacts");
  }
  private stagePaths(scope: Scope) {
    return { data: join(this.dir(scope), `${scope.workId}.part`), meta: join(this.dir(scope), `${scope.workId}.stage.json`), result: join(this.dir(scope), `${scope.workId}.result.json`) };
  }
  private artifactPaths(scope: Pick<Scope, "tenantId" | "sessionId">, id: string) {
    return { data: join(this.dir(scope), `${id}.bin`), meta: join(this.dir(scope), `${id}.json`) };
  }

  async begin(input: Start, maxBytes = this.maxBytes): Promise<{ offset: number }> {
    if (!Number.isSafeInteger(input.size) || input.size < 0 || input.size > Math.min(this.maxBytes, maxBytes) || !Number.isSafeInteger(maxBytes) || maxBytes < 0 || !/^[a-f0-9]{64}$/.test(input.sha256)) {
      throw new Error(`Output exceeds ${Math.min(this.maxBytes, maxBytes)} byte limit or has invalid metadata`);
    }
    const bundle = validateTransferBundle(input.bundlePlan, input.bundle, input.size);
    await mkdir(this.dir(input), { recursive: true });
    const paths = this.stagePaths(input);
    const stage: Stage = { scope: { tenantId: input.tenantId, sessionId: input.sessionId, environmentId: input.environmentId, workId: input.workId, generation: input.generation, sandboxId: input.sandboxId }, relativePath: input.relativePath, size: input.size, sha256: input.sha256, bundle };
    // A reclaimed work may restart transfer. Its old incomplete part has no public identity.
    await rm(paths.data, { force: true });
    await writeFile(paths.data, new Uint8Array(), { flag: "wx" });
    await writeFile(paths.meta, JSON.stringify(stage), { flag: "w" });
    return { offset: 0 };
  }

  async append(scope: Scope, offset: number, bytes: Uint8Array): Promise<{ offset: number }> {
    if (!Number.isSafeInteger(offset) || offset < 0 || bytes.length < 1 || bytes.length > CHUNK_BYTES) {
      throw new Error("Invalid output chunk");
    }
    const stage = await this.readStage(scope);
    const path = this.stagePaths(scope).data;
    const handle = await open(path, "r+");
    try {
      const current = (await handle.stat()).size;
      if (current >= offset + bytes.length) {
        const existing = new Uint8Array(bytes.length);
        await handle.read(existing, 0, bytes.length, offset);
        if (Buffer.compare(existing, bytes) !== 0) throw new Error("Output retry chunk differs from stored bytes");
        return { offset: offset + bytes.length };
      }
      if (current !== offset || current + bytes.length > stage.size) throw new Error("Output chunk offset or size mismatch");
      await handle.write(bytes, 0, bytes.length, offset);
      await handle.sync();
      return { offset: current + bytes.length };
    } finally { await handle.close(); }
  }

  async complete(scope: Scope): Promise<ArtifactFile> {
    const prior = await readFile(this.stagePaths(scope).result, "utf8").catch(() => null);
    if (prior) {
      const id = JSON.parse(prior) as string;
      const existing = await this.readMeta(scope, id);
      if (existing && existing.environment_id === scope.environmentId && existing.sandbox_id === scope.sandboxId && existing.sandbox_generation === scope.generation) return existing;
    }
    const stage = await this.readStage(scope);
    const paths = this.stagePaths(scope);
    const size = (await stat(paths.data)).size;
    if (size !== stage.size) throw new Error("Output transfer is incomplete");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(paths.data)) hash.update(chunk);
    if (hash.digest("hex") !== stage.sha256) {
      await rm(paths.data, { force: true });
      await rm(paths.meta, { force: true });
      throw new Error("Output transfer checksum mismatch");
    }
    const identity = [scope.tenantId, scope.sessionId, String(scope.generation), stage.relativePath, stage.sha256];
    if (stage.bundle) identity.push(JSON.stringify(stage.bundle));
    const id = `artifact-${createHash("sha256").update(identity.join("\0")).digest("hex")}`;
    const final = this.artifactPaths(scope, id);
    const now = new Date();
    const artifact: ArtifactFile = {
      ...(stage.bundle ? { kind: "bundle" as const, bundle: stage.bundle } : {}),
      id, tenant_id: scope.tenantId, session_id: scope.sessionId, environment_id: scope.environmentId,
      sandbox_id: scope.sandboxId, sandbox_generation: scope.generation,
      filename: stage.relativePath.split("/").at(-1)!, relative_path: stage.relativePath,
      size_bytes: stage.size, sha256: stage.sha256, collection_status: "complete",
      collected_at: now.toISOString(), expires_at: new Date(now.getTime() + this.ttlMs).toISOString(),
    };
    const existing = await this.readMeta(scope, id);
    if (existing) {
      await rm(paths.data, { force: true });
    } else {
      await rm(final.meta, { force: true });
      await rm(final.data, { force: true });
      await rename(paths.data, final.data);
      const tmp = `${final.meta}.${randomUUID()}.tmp`;
      await writeFile(tmp, JSON.stringify(artifact), { flag: "wx" });
      await rename(tmp, final.meta);
    }
    await rm(paths.meta, { force: true });
    await writeFile(paths.result, JSON.stringify(id), { flag: "w" });
    return existing ?? artifact;
  }

  async list(tenantId: string, sessionId: string): Promise<ArtifactFile[]> {
    const scope = { tenantId, sessionId };
    let names: string[];
    try { names = await readdir(this.dir(scope)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const found = await Promise.all(names.filter((name) => /^artifact-[a-f0-9]{64}\.json$/.test(name)).map((name) => this.readMeta(scope, name.slice(0, -5))));
    return found.filter((value): value is ArtifactFile => value !== null);
  }

  async describe(tenantId: string, sessionId: string, id: string) {
    const scope = { tenantId, sessionId };
    const meta = await this.readMeta(scope, id);
    if (!meta) return null;
    const file = await stat(this.artifactPaths(scope, id).data).catch(() => null);
    return file?.isFile() && file.size === meta.size_bytes ? meta : null;
  }

  async read(tenantId: string, sessionId: string, id: string) {
    const scope = { tenantId, sessionId };
    const meta = await this.describe(tenantId, sessionId, id);
    if (!meta) return null;
    const data = this.artifactPaths(scope, id).data;
    const hash = createHash("sha256");
    try {
      for await (const chunk of createReadStream(data)) hash.update(chunk);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (hash.digest("hex") !== meta.sha256) return null;
    return { body: Readable.toWeb(createReadStream(data)) as unknown as ReadableStream<Uint8Array>, size: meta.size_bytes,
      contentType: meta.bundle ? "application/zip" : "application/octet-stream", attachmentFilename: meta.bundle ? meta.filename : undefined };
  }

  /** Copy a verified snapshot before the Session output can disappear. */
  async snapshot(tenantId: string, sessionId: string, id: string, acceptSize: (size: number) => boolean = () => true) {
    const scope = { tenantId, sessionId };
    const artifact = await this.readMeta(scope, id);
    if (!artifact || !Number.isFinite(Date.parse(artifact.expires_at))) return null;
    if (!acceptSize(artifact.size_bytes)) return null;
    const bytes = await readFile(this.artifactPaths(scope, id).data).catch(() => null);
    if (!bytes || bytes.length !== artifact.size_bytes || createHash("sha256").update(bytes).digest("hex") !== artifact.sha256 ||
        Date.parse(artifact.expires_at) <= Date.now()) return null;
    return { artifact, bytes };
  }

  private async readMeta(scope: Pick<Scope, "tenantId" | "sessionId">, id: string): Promise<ArtifactFile | null> {
    if (!/^artifact-[a-f0-9]{64}$/.test(id)) return null;
    try {
      const value = JSON.parse(await readFile(this.artifactPaths(scope, id).meta, "utf8")) as ArtifactFile;
      if (value.id !== id || value.tenant_id !== scope.tenantId || value.session_id !== scope.sessionId || value.collection_status !== "complete" || Date.parse(value.expires_at) <= Date.now()) return null;
      return value;
    } catch { return null; }
  }

  private async readStage(scope: Scope): Promise<Stage> {
    const stage = JSON.parse(await readFile(this.stagePaths(scope).meta, "utf8")) as Stage;
    if (stage.scope.tenantId !== scope.tenantId || stage.scope.sessionId !== scope.sessionId ||
        stage.scope.environmentId !== scope.environmentId || stage.scope.workId !== scope.workId ||
        stage.scope.sandboxId !== scope.sandboxId || stage.scope.generation !== scope.generation) {
      throw new Error("Output transfer scope mismatch");
    }
    return stage;
  }

  /** Reclaim expired complete bytes and abandoned transfers without touching other Session files. */
  async sweepExpired(nowMs = Date.now()): Promise<number> {
    let removed = 0;
    const tenants = await readdir(this.outputsRoot, { withFileTypes: true }).catch(() => []);
    for (const tenant of tenants) {
      if (!tenant.isDirectory()) continue;
      const sessions = await readdir(join(this.outputsRoot, tenant.name), { withFileTypes: true }).catch(() => []);
      for (const session of sessions) {
        if (!session.isDirectory()) continue;
        const dir = this.dir({ tenantId: tenant.name, sessionId: session.name });
        const names = await readdir(dir).catch(() => []);
        for (const name of names) {
          if (/^artifact-[a-f0-9]{64}\.json$/.test(name)) {
            const meta = await readFile(join(dir, name), "utf8").then((text) => JSON.parse(text) as ArtifactFile).catch(() => null);
            if (meta && Date.parse(meta.expires_at) <= nowMs) {
              await rm(join(dir, name), { force: true });
              await rm(join(dir, `${name.slice(0, -5)}.bin`), { force: true });
              removed++;
            }
          } else if (/^artifact-[a-f0-9]{64}\.bin$/.test(name)) {
            const metaPath = join(dir, `${name.slice(0, -4)}.json`);
            const [meta, info] = await Promise.all([stat(metaPath).catch(() => null), stat(join(dir, name)).catch(() => null)]);
            if (!meta && info && info.mtimeMs + this.ttlMs <= nowMs) { await rm(join(dir, name), { force: true }); removed++; }
          } else if (/^[a-zA-Z0-9_-]+\.(part|stage\.json|result\.json)$/.test(name)) {
            const info = await stat(join(dir, name)).catch(() => null);
            if (info && info.mtimeMs + this.ttlMs <= nowMs) { await rm(join(dir, name), { force: true }); removed++; }
          }
        }
      }
    }
    return removed;
  }
}
