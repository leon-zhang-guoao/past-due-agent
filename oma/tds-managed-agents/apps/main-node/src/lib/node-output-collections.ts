import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { CollectedSessionArtifact, SessionOutputCollection } from "@open-managed-agents/http-routes";
import type { BundleDeliveryCandidate, NodeArtifactDelivery } from "./node-artifact-delivery.js";
import { bundleContains, type ArtifactBundleDeclaration } from "./node-artifact-bundles.js";
import { SandboxCollectionUnavailableError, type SandboxOutputProtection } from "./sandbox-monitoring.js";

export interface OutputInventoryEntry { relative_path: string; size_bytes: number; error?: string }
type CollectionEntry = OutputInventoryEntry & { bundle?: BundleDeliveryCandidate };
type BundleCollection = {
  delivery: Pick<NodeArtifactDelivery, "currentBundles" | "setResult">;
  transfer(input: {
    scope: OutputCollectionScope;
    declaration: ArtifactBundleDeclaration;
    timeoutMs: number;
    signal: AbortSignal;
    maxBytes: number;
    maxFiles: number;
    collectionId?: string;
  }): Promise<CollectedSessionArtifact>;
};

export interface OutputCollectionScope { tenantId: string; sessionId: string; environmentId: string; sandboxId: string; generation: number }

/** Coordinates a bounded scan using the existing single-file, lease-fenced binary transfer. */
export class NodeOutputCollections {
  private readonly active = new Map<string, {
    scope: OutputCollectionScope;
    reason: SessionOutputCollection["reason"];
    promise: Promise<SessionOutputCollection>;
    controller: AbortController;
  }>();
  readonly limits: { max_files: number; max_total_bytes: number; max_file_bytes: number; timeout_ms: number; retries: number };
  constructor(private readonly root: string, private readonly deps: {
    protection?: Pick<SandboxOutputProtection, "run">;
    bundles?: BundleCollection;
    inventory(scope: OutputCollectionScope, timeoutMs: number, signal?: AbortSignal, collectionId?: string): Promise<OutputInventoryEntry[]>;
    collect(scope: OutputCollectionScope, relativePath: string, timeoutMs: number, signal?: AbortSignal, maxBytes?: number, collectionId?: string): Promise<CollectedSessionArtifact>;
  }, limits: Partial<NodeOutputCollections["limits"]> = {}) {
    this.limits = { max_files: limits.max_files ?? 100, max_total_bytes: limits.max_total_bytes ?? 256 * 1024 * 1024,
      max_file_bytes: limits.max_file_bytes ?? 32 * 1024 * 1024, timeout_ms: limits.timeout_ms ?? 120_000, retries: limits.retries ?? 1 };
    if (!Number.isSafeInteger(this.limits.max_files) || this.limits.max_files < 1 ||
        !Number.isSafeInteger(this.limits.max_total_bytes) || this.limits.max_total_bytes < 1 ||
        !Number.isSafeInteger(this.limits.max_file_bytes) || this.limits.max_file_bytes < 1 ||
        !Number.isSafeInteger(this.limits.timeout_ms) || this.limits.timeout_ms < 1_000 || this.limits.timeout_ms > 2_147_483_647 ||
        !Number.isSafeInteger(this.limits.retries) || this.limits.retries < 0 || this.limits.retries > 5) throw new Error("Invalid Session output collection limits");
  }

  private path(scope: Pick<OutputCollectionScope, "tenantId" | "sessionId">) {
    return join(resolve(this.root, scope.tenantId, scope.sessionId, ".artifacts"), "collection.json");
  }

  async read(tenantId: string, sessionId: string): Promise<SessionOutputCollection | null> {
    try {
      const report = JSON.parse(await readFile(this.path({ tenantId, sessionId }), "utf8")) as SessionOutputCollection;
      if (report.status === "running" && !this.active.has(`${tenantId}\0${sessionId}`)) {
        report.status = report.collected_count ? "partial" : "failed";
        report.error = "Output collection interrupted by host restart; retry with a live sandbox";
        report.finished_at = new Date().toISOString();
        report.observed_ms = Math.max(0, Date.now() - Date.parse(report.started_at));
        await this.save({ tenantId, sessionId }, report);
      }
      return report;
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }

  private async bounded<T>(operation: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("collection time limit exceeded")), Math.max(1, timeoutMs));
        onAbort = () => reject(signal!.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
      })]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  private async save(scope: Pick<OutputCollectionScope, "tenantId" | "sessionId">, report: SessionOutputCollection) {
    const path = this.path(scope);
    await mkdir(resolve(path, ".."), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(report), { flag: "wx" });
    await rename(tmp, path);
  }

  async collect(scope: OutputCollectionScope, reason: "manual" | "turn-complete" | "teardown"): Promise<SessionOutputCollection> {
    const key = `${scope.tenantId}\0${scope.sessionId}`;
    const current = this.active.get(key);
    if (current && (current.scope.sandboxId !== scope.sandboxId || current.scope.generation !== scope.generation ||
      current.scope.environmentId !== scope.environmentId)) {
      current.controller.abort(new SandboxCollectionUnavailableError());
      await current.promise.catch(() => undefined);
      return this.collect(scope, reason);
    }
    if (current) {
      // Background scans omit pending Bundles. A user collecting all outputs
      // must get a manual scan once the background lease is released.
      if (reason === "manual" && current.reason !== "manual" && this.deps.bundles) {
        await current.promise.catch(() => undefined);
        return this.collect(scope, reason);
      }
      if (reason !== "teardown") return current.promise;
      const timer = setTimeout(() => current.controller.abort(new Error("teardown collection time limit exceeded")), Math.min(10_000, this.limits.timeout_ms));
      try { return await current.promise; }
      finally { clearTimeout(timer); }
    }
    const controller = new AbortController();
    const timeoutMs = reason === "teardown" ? Math.min(10_000, this.limits.timeout_ms) : this.limits.timeout_ms;
    const timer = setTimeout(() => controller.abort(new Error(`${reason === "teardown" ? "teardown " : ""}collection time limit exceeded`)),
      timeoutMs);
    const run = (collectionId?: string) => this.collectNow(scope, reason, controller.signal, collectionId);
    const pending = this.deps.protection
      ? this.deps.protection.run(scope, timeoutMs, run).catch((error) => {
        if (!(error instanceof SandboxCollectionUnavailableError)) throw error;
        return this.unavailable(scope, reason, error.message);
      })
      : run();
    const active = { scope, reason, promise: pending, controller };
    this.active.set(key, active);
    try { return await pending; }
    finally {
      clearTimeout(timer);
      if (this.active.get(key) === active) this.active.delete(key);
    }
  }

  private async collectNow(scope: OutputCollectionScope, reason: "manual" | "turn-complete" | "teardown", signal: AbortSignal, collectionId?: string): Promise<SessionOutputCollection> {
    const started = Date.now();
    const previous = await this.read(scope.tenantId, scope.sessionId);
    const report: SessionOutputCollection = {
      status: "running", reason, started_at: new Date(started).toISOString(), observed_ms: 0,
      sandbox_generation: scope.generation, sandbox_unavailable: false,
      attempt: (previous?.attempt ?? 0) + 1, limits: this.limits, files: [],
      discovered_count: 0, discovered_bytes: 0, collected_count: 0, collected_bytes: 0,
    };
    // Teardown, including forced Session deletion, has a short fixed upper bound.
    report.limits = { ...this.limits, timeout_ms: reason === "teardown" ? Math.min(10_000, this.limits.timeout_ms) : this.limits.timeout_ms };
    await this.save(scope, report);
    let entries: CollectionEntry[];
    try {
      const [inventory, bundles = []] = await this.bounded(Promise.all([
        this.deps.inventory(scope, report.limits.timeout_ms, signal, collectionId),
        this.deps.bundles?.delivery.currentBundles(scope),
      ]), report.limits.timeout_ms, signal);
      const pending = reason === "manual" ? bundles.filter((bundle) => !bundle.artifactId) : [];
      entries = [
        ...pending.map((bundle) => ({ relative_path: bundle.declaration.name, size_bytes: 0, bundle })),
        ...inventory.filter(({ relative_path }) => !bundles.some(({ declaration }) => bundleContains(declaration, "outputs/" + relative_path)) &&
          !pending.some(({ declaration }) => declaration.name === relative_path)),
      ];
    } catch (error) {
      report.status = "failed";
      report.error = error instanceof Error ? error.message : String(error);
      report.sandbox_unavailable = /no live sandbox|missing sandbox|not found|unavailable|exited/i.test(report.error);
      report.observed_ms = Date.now() - started;
      report.finished_at = new Date().toISOString();
      await this.save(scope, report);
      return report;
    }
    report.discovered_count = entries.length;
    report.discovered_bytes = entries.reduce((sum, entry) => sum + entry.size_bytes, 0);
    let remainingFiles = this.limits.max_files;
    for (const entry of entries) {
      const maxFiles = remainingFiles--;
      const row: SessionOutputCollection["files"][number] = { relative_path: entry.relative_path, size_bytes: entry.size_bytes, status: "failed", attempts: 0 };
      report.files.push(row);
      if (entry.error) { row.error = entry.error; continue; }
      if (maxFiles <= 0) { row.status = "skipped"; row.error = "file count limit exceeded"; continue; }
      if (entry.size_bytes > this.limits.max_file_bytes) { row.status = "skipped"; row.error = "per-file byte limit exceeded"; continue; }
      if (report.collected_bytes + entry.size_bytes > this.limits.max_total_bytes) { row.status = "skipped"; row.error = "total byte limit exceeded"; continue; }
      for (let attempt = 0; attempt <= this.limits.retries; attempt++) {
        if (signal.aborted) { row.error = String(signal.reason); break; }
        const remaining = report.limits.timeout_ms - (Date.now() - started);
        if (remaining <= 0) { row.error = "collection time limit exceeded"; break; }
        row.attempts++;
        try {
          const maxBytes = Math.min(this.limits.max_file_bytes, this.limits.max_total_bytes - report.collected_bytes);
          const bundle = entry.bundle;
          const bundleCollection = this.deps.bundles;
          const transfer = bundle && bundleCollection
            ? bundleCollection.transfer({ scope, declaration: bundle.declaration, timeoutMs: remaining, signal, maxBytes, maxFiles, collectionId })
            : this.deps.collect(scope, entry.relative_path, remaining, signal, maxBytes, collectionId);
          const artifact = await this.bounded(transfer, remaining, signal);
          if (bundle && bundleCollection) {
            if (!artifact.bundle) throw new Error("Bundle collection result is incomplete");
            await bundleCollection.delivery.setResult(scope, bundle.responseSeq, entry.relative_path, artifact);
            remainingFiles -= artifact.bundle.members.length - 1;
            report.discovered_bytes += artifact.size_bytes;
          }
          row.size_bytes = artifact.size_bytes;
          row.status = "complete";
          row.artifact_id = artifact.id;
          report.collected_count++;
          report.collected_bytes += artifact.size_bytes;
          delete row.error;
          break;
        } catch (error) {
          row.error = error instanceof Error ? error.message : String(error);
          if (error instanceof SandboxCollectionUnavailableError) {
            report.sandbox_unavailable = true;
            report.error = row.error;
            break;
          }
        }
      }
      await this.save(scope, report);
    }
    if (signal.aborted) {
      report.error = signal.reason instanceof Error ? signal.reason.message : String(signal.reason);
      report.sandbox_unavailable ||= signal.reason instanceof SandboxCollectionUnavailableError;
    }
    report.status = !report.error && report.files.every((row) => row.status === "complete")
      ? "complete" : report.collected_count ? "partial" : "failed";
    report.observed_ms = Date.now() - started;
    report.finished_at = new Date().toISOString();
    await this.save(scope, report);
    return report;
  }

  async unavailable(input: { tenantId: string; sessionId: string; generation?: number }, reason: "manual" | "turn-complete" | "teardown", error: string): Promise<SessionOutputCollection> {
    const previous = await this.read(input.tenantId, input.sessionId);
    const report: SessionOutputCollection = { status: "failed", reason, started_at: new Date().toISOString(), finished_at: new Date().toISOString(),
      observed_ms: 0, sandbox_generation: input.generation ?? previous?.sandbox_generation ?? 0, sandbox_unavailable: true,
      attempt: (previous?.attempt ?? 0) + 1, limits: this.limits, discovered_count: 0, discovered_bytes: 0,
      collected_count: 0, collected_bytes: 0, files: [], error };
    await this.save(input, report);
    return report;
  }

  async delete(tenantId: string, sessionId: string): Promise<void> { await rm(this.path({ tenantId, sessionId }), { force: true }); }
}
