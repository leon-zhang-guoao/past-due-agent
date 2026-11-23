import type { BlobStore } from "@open-managed-agents/blob-store";
import type { FileService } from "@open-managed-agents/files-store";
import { getLogger } from "@open-managed-agents/observability";
import type { SandboxExecutor } from "@open-managed-agents/sandbox";
import type { SessionService } from "@open-managed-agents/sessions-store";
import type { SessionEvent } from "@open-managed-agents/shared";
import { basename } from "node:path";
import { SandboxFileBatchWriter } from "./sandbox-file-batch-writer.js";
import type { PinnedPaperlessDocument } from "./paperless-document.js";

const log = getLogger("node-session-file-mounter");
const LEGACY_SESSION_UPLOADS_DIR = "/sandbox/session/uploads";
const LEGACY_WORKSPACE_FILES_DIR = "/sandbox/files";

export interface NodeSessionFileMounterOptions {
  tenantId: string;
  sessionId: string;
  sessions: Pick<SessionService, "listResources">;
  files: Pick<FileService, "get" | "list">;
  blobs: BlobStore;
  paperlessBytes?: (resource: PinnedPaperlessDocument) => Promise<Uint8Array>;
  /** File IDs explicitly attached to user messages, independently of list(). */
  referencedFileIds?: () => Promise<readonly string[]>;
  onTiming?: (timing: {
    stage: FileSyncTimingStage;
    durationMs: number;
    sizeBytes?: number;
  }) => void;
}

type FileSyncTimingStage =
  | "sync" | "legacy_cleanup" | "list_resources" | "list_uploads"
  | "file_lookup" | "blob_get" | "blob_read" | "sandbox_cleanup" | "sandbox_write";

/**
 * The exact, final sandbox location selected for a session attachment.
 * This is deliberately a small projection rather than a runtime profile:
 * it describes only files that this mounter successfully made available for
 * the current session turn.
 */
export interface SessionAttachmentManifestEntry {
  fileId: string;
  path: string;
  mediaType: string;
}

interface FileMountTarget {
  fileId: string;
  path: string;
  resourceId?: string;
  r2Key?: string;
}

/**
 * Incrementally materialises file resources into a Node-hosted sandbox.
 *
 * A session sandbox can be created before the user uploads a file. sync() is
 * therefore called on assignment open and before each user message, and only
 * writes resource rows it has not successfully mounted before. Calls are
 * serialised so concurrent HTTP/worker wakeups cannot upload the same file twice.
 */
export class NodeSessionFileMounter {
  private readonly mountedTargets = new Map<string, string>();
  private manifest: readonly SessionAttachmentManifestEntry[] = [];
  private legacyWorkspaceFilesCleaned = false;
  private syncTail: Promise<void> = Promise.resolve();

  constructor(private readonly options: NodeSessionFileMounterOptions) {}

  sync(sandbox: SandboxExecutor, messageFileIds: readonly string[] = []): Promise<void> {
    const run = this.syncTail.then(() => this.measure("sync", () => this.syncNow(sandbox, messageFileIds)));
    this.syncTail = run.catch(() => {});
    return run;
  }

  /** Snapshot of attachments successfully materialized by the last sync. */
  attachmentManifest(): readonly SessionAttachmentManifestEntry[] {
    return this.manifest;
  }

  private async syncNow(sandbox: SandboxExecutor, messageFileIds: readonly string[]): Promise<void> {
    const directories = mountDirectories(sandbox);
    await this.measure("legacy_cleanup", () => this.cleanLegacyWorkspaceFiles(sandbox, directories));
    const resources = await this.measure("list_resources", () => this.options.sessions.listResources({
      tenantId: this.options.tenantId,
      sessionId: this.options.sessionId,
    }));

    const targets = new Map<string, FileMountTarget>();
    for (const row of resources) {
      if (row.type !== "file") continue;
      const resource = row.resource as unknown as Record<string, unknown>;
      const fileId = typeof resource.file_id === "string" ? resource.file_id : "";
      if (!fileId) {
        throw new Error(`session file resource ${row.id} is missing file_id`);
      }
      const configuredPath =
        typeof resource.mount_path === "string" && resource.mount_path.length > 0
          ? resource.mount_path
          : `${directories.sessionResources}/${fileId}`;
      const path = remapLegacyDefaultMount(configuredPath, directories);
      targets.set(`${fileId}\0${path}`, { fileId, path, resourceId: row.id });
    }

    // Session Detail uploads use file.scope_id/session_id and do not create a
    // session_resources row. They are still first-class session attachments
    // and must be visible to tools in the same standard uploads directory.
    const scopedFiles = await this.measure("list_uploads", () => this.options.files.list({
      tenantId: this.options.tenantId,
      sessionId: this.options.sessionId,
      order: "asc",
      limit: 1000,
    }));
    for (const file of scopedFiles) {
      const path = `${directories.sessionUploads}/${file.id}`;
      const key = `${file.id}\0${path}`;
      if (!targets.has(key)) {
        targets.set(key, { fileId: file.id, path, r2Key: file.r2_key });
      }
    }

    // If the session-scoped list misses an uploaded file on the first turn,
    // the user.message still carries its explicit ID. Resolve those IDs
    // directly with get(); this also covers workspace library attachments.
    const listedIds = new Set(scopedFiles.map((file) => file.id));
    const referencedIds = new Set([
      ...(await this.options.referencedFileIds?.() ?? []),
      ...messageFileIds,
    ]);
    const unlistedReferences = [...referencedIds].filter((fileId) => !listedIds.has(fileId));
    if (unlistedReferences.length > 0) {
      log.warn({
        op: "session.file.reference_absent_from_session_list",
        session_id: this.options.sessionId,
        count: unlistedReferences.length,
      }, "resolving message attachments directly by file ID");
    }
    for (const fileId of referencedIds) {
      const path = `${directories.sessionUploads}/${fileId}`;
      const key = `${fileId}\0${path}`;
      if (!targets.has(key)) targets.set(key, { fileId, path });
    }

    // Workspace files are a reusable library, not an implicit grant to every
    // agent. They reach this sandbox only through an explicit session resource
    // above. This prevents unrelated workspace documents from competing with
    // the file the operator attached to the current conversation.

    const resolved = [] as Array<{
      target: FileMountTarget;
      r2Key: string;
      filename: string;
      mediaType: string;
    }>;
    for (const target of targets.values()) {
      const file = await this.measure("file_lookup", () => this.options.files.get({
        tenantId: this.options.tenantId,
        fileId: target.fileId,
      }));
      if (!file) {
        throw new Error(
          `session file resource ${target.resourceId} references missing file ${target.fileId}`,
        );
      }
      resolved.push({
        target,
        r2Key: target.r2Key ?? file.r2_key,
        filename: file.filename,
        mediaType: file.media_type,
      });
    }

    const filenameCounts = new Map<string, number>();
    for (const entry of resolved) {
      const defaultDirectory = defaultMountDirectory(entry.target, directories);
      if (!defaultDirectory) continue;
      const filename = safeFilename(entry.filename);
      if (!filename) continue;
      const aliasPath = `${defaultDirectory}/${filename}`;
      filenameCounts.set(aliasPath, (filenameCounts.get(aliasPath) ?? 0) + 1);
    }

    const mounts = resolved.map((entry) => {
      const filename = safeFilename(entry.filename);
      const defaultDirectory = defaultMountDirectory(entry.target, directories);
      const aliasPath = filename && defaultDirectory ? `${defaultDirectory}/${filename}` : null;
      const path = aliasPath && filenameCounts.get(aliasPath) === 1
        ? aliasPath
        : entry.target.path;
      return {
        ...entry,
        path,
        filenameAlias: path === aliasPath ? aliasPath : null,
        legacyFilenamePath: path === aliasPath ? null : aliasPath,
        mountKey: `${entry.target.fileId}\0${path}`,
      };
    });
    const expectedMountedPaths = new Map(mounts.map((entry) => [entry.mountKey, entry.path]));
    for (const row of resources) {
      if (row.type !== "paperless_document") continue;
      const resource = row.resource as unknown as PinnedPaperlessDocument;
      const path = remapLegacyDefaultMount(resource.mount_path || `${directories.sessionResources}/${row.id}/${safeFilename(resource.filename) || "document"}`, directories);
      expectedMountedPaths.set(`paperless:${row.id}\0${path}`, path);
    }
    const mountedPathsBeforeSync = new Set(this.mountedTargets.values());

    for (const [targetKey, path] of this.mountedTargets) {
      if (expectedMountedPaths.has(targetKey)) continue;
      await this.measure("sandbox_cleanup", () => sandbox.exec(`rm -f -- ${shellQuote(path)}`));
      this.mountedTargets.delete(targetKey);
      log.info({
        op: "session.file.unmount",
        session_id: this.options.sessionId,
        sandbox_path: path,
      }, "session file removed from sandbox after detachment");
    }

    // When a sandbox created by an older version is first opened with two
    // same-named uploads, its old filename alias is not represented in this
    // process's mountedTargets map. Clear it before exposing the id-only
    // collision paths. Paths that were tracked above have already been
    // unmounted, so avoid issuing the same cleanup twice.
    const legacyFilenamePaths = new Set(
      mounts.flatMap((entry) => entry.legacyFilenamePath ? [entry.legacyFilenamePath] : []),
    );
    for (const path of legacyFilenamePaths) {
      if (mountedPathsBeforeSync.has(path)) continue;
      await this.measure("sandbox_cleanup", () => sandbox.exec(`rm -f -- ${shellQuote(path)}`));
    }

    const writer = new SandboxFileBatchWriter(sandbox, {
      measureWrite: (run, sizeBytes) => this.measure("sandbox_write", run, sizeBytes),
    });
    for (const entry of mounts) {
      if (this.mountedTargets.has(entry.mountKey)) continue;

      const blob = await this.measure("blob_get", () => this.options.blobs.get(entry.r2Key));
      if (!blob) {
        throw new Error(`session file ${entry.target.fileId} content is missing at ${entry.r2Key}`);
      }

      const bytes = await this.measure("blob_read", () => blob.bytes());
      // An earlier OMA version mounted unique files twice: at the file ID and
      // at the filename. Remove that legacy duplicate when this sandbox is
      // first synchronised under the one-path policy.
      if (entry.path !== entry.target.path) {
        await this.measure("sandbox_cleanup", () => sandbox.exec(`rm -f -- ${shellQuote(entry.target.path)}`));
      }
      await writer.add({ path: entry.path, bytes }, () => {
        // Advance the incremental state only after the whole batch succeeds.
        this.mountedTargets.set(entry.mountKey, entry.path);
        log.info({
          op: "session.file.mount",
          session_id: this.options.sessionId,
          resource_id: entry.target.resourceId,
          file_id: entry.target.fileId,
          sandbox_path: entry.path,
          filename_alias: entry.filenameAlias,
          size_bytes: bytes.byteLength,
        }, "session file mounted into sandbox");
      });
    }
    await writer.flush();

    const paperlessMounts: SessionAttachmentManifestEntry[] = [];
    for (const row of resources) {
      if (row.type !== "paperless_document") continue;
      if (!this.options.paperlessBytes) throw new Error("Paperless document mounting is unavailable");
      const resource = row.resource as unknown as PinnedPaperlessDocument;
      const path = remapLegacyDefaultMount(resource.mount_path || `${directories.sessionResources}/${row.id}/${safeFilename(resource.filename) || "document"}`, directories);
      if (!path.startsWith(`${directories.sessionResources}/`)) throw new Error("Invalid Paperless document mount path");
      // Always recheck the pinned source and current connection authority,
      // including when this process already mounted the file on an earlier turn.
      let bytes: Uint8Array;
      try {
        bytes = await this.options.paperlessBytes(resource);
      } catch (error) {
        await this.measure("sandbox_cleanup", () => sandbox.exec(`rm -f -- ${shellQuote(path)}`));
        throw error;
      }
      const key = `paperless:${row.id}\0${path}`;
      // The Agent may have edited its prior sandbox copy. Materialize a fresh
      // copy on every turn; the source and checksum remain immutable.
      await this.measure("sandbox_cleanup", () => sandbox.exec(`rm -f -- ${shellQuote(path)}`));
      await writer.add({ path, bytes }, () => this.mountedTargets.set(key, path));
      paperlessMounts.push({ fileId: row.id, path, mediaType: resource.media_type });
    }
    await writer.flush();
    for (const entry of paperlessMounts) await sandbox.exec(`chmod 444 -- ${shellQuote(entry.path)}`);

    // Publish the manifest only after all writes complete. A failed sync
    // aborts the turn before a Harness can use this data, so it never points
    // an Agent at a half-mounted attachment set.
    this.manifest = [
      ...mounts.map((entry) => ({ fileId: entry.target.fileId, path: entry.path, mediaType: entry.mediaType })),
      ...paperlessMounts,
    ].sort((left, right) => left.path.localeCompare(right.path));
    log.info({
      op: "session.file.sync_complete",
      session_id: this.options.sessionId,
      scoped_file_count: scopedFiles.length,
      referenced_file_count: referencedIds.size,
      message_file_count: messageFileIds.length,
      mounted_file_count: this.manifest.length,
    }, "session attachments synchronized");
  }

  private async measure<T>(
    stage: FileSyncTimingStage,
    run: () => T | Promise<T>,
    sizeBytes?: number,
  ): Promise<T> {
    const startedAt = performance.now();
    try {
      return await run();
    } finally {
      try {
        this.options.onTiming?.({ stage, durationMs: performance.now() - startedAt, sizeBytes });
      } catch {
        // Diagnostic callbacks cannot interrupt attachment mounting.
      }
    }
  }

  private async cleanLegacyWorkspaceFiles(
    sandbox: SandboxExecutor,
    directories: ReturnType<typeof mountDirectories>,
  ): Promise<void> {
    if (this.legacyWorkspaceFilesCleaned) return;
    const legacyDirectory = `${directories.workspace}/files`;
    await sandbox.exec(`rm -rf -- ${shellQuote(legacyDirectory)}`);
    this.legacyWorkspaceFilesCleaned = true;
    log.info({
      op: "session.file.clear_legacy_workspace_mounts",
      session_id: this.options.sessionId,
      sandbox_path: legacyDirectory,
    }, "cleared legacy automatically mounted workspace files from sandbox");
  }
}

/** Explicit file references in the session's user messages. */
export function fileIdsReferencedByMessages(events: readonly SessionEvent[]): string[] {
  const ids = new Set<string>();
  for (const event of events) {
    if (event.type !== "user.message") continue;
    for (const block of event.content ?? []) {
      if (block.type !== "document" && block.type !== "image") continue;
      const source = block.source as { type?: string; file_id?: string } | undefined;
      if (source?.type === "file" && source.file_id) ids.add(source.file_id);
    }
  }
  return [...ids];
}

function safeFilename(filename: string): string | null {
  const value = basename(filename.replace(/\\/g, "/")).trim();
  return value && value !== "." && value !== ".." ? value : null;
}

function mountDirectories(sandbox: SandboxExecutor): {
  workspace: string;
  sessionUploads: string;
  sessionResources: string;
} {
  const workspace = sandbox.getHomeDir?.() || "/sandbox";
  return {
    workspace,
    sessionUploads: `${workspace}/session/uploads`,
    sessionResources: `${workspace}/session/resources`,
  };
}

function remapLegacyDefaultMount(
  path: string,
  directories: ReturnType<typeof mountDirectories>,
): string {
  if (path === LEGACY_SESSION_UPLOADS_DIR || path.startsWith(`${LEGACY_SESSION_UPLOADS_DIR}/`)) {
    return `${directories.sessionUploads}${path.slice(LEGACY_SESSION_UPLOADS_DIR.length)}`;
  }
  if (path === LEGACY_WORKSPACE_FILES_DIR || path.startsWith(`${LEGACY_WORKSPACE_FILES_DIR}/`)) {
    return `${directories.sessionResources}${path.slice(LEGACY_WORKSPACE_FILES_DIR.length)}`;
  }
  if (path.startsWith("/sandbox/session/resources/")) {
    return `${directories.sessionResources}${path.slice("/sandbox/session/resources".length)}`;
  }
  return path;
}

function defaultMountDirectory(
  target: FileMountTarget,
  directories: ReturnType<typeof mountDirectories>,
): string | null {
  if (target.path === `${directories.sessionUploads}/${target.fileId}`) {
    return directories.sessionUploads;
  }
  if (target.path === `${directories.sessionResources}/${target.fileId}`) {
    return directories.sessionResources;
  }
  return null;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
