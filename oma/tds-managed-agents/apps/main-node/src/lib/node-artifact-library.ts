import { createHash, randomUUID } from "node:crypto";
import type { BlobStore } from "@open-managed-agents/blob-store";
import { decideResourceAccess, type ResourceAccessContext } from "@open-managed-agents/authorization";
import type { SessionRow } from "@open-managed-agents/sessions-store";
import { guessSessionOutputMime } from "@open-managed-agents/shared";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { NodeSessionArtifactStore } from "./node-session-artifacts.js";

import type { ArtifactBundleManifest } from "@open-managed-agents/api-types";
import { ensureBundleColumn } from "./node-artifact-bundles.js";

export interface SavedArtifact {
  id: string;
  kind: "file" | "bundle";
  bundle?: ArtifactBundleManifest;
  filename: string;
  relative_path: string;
  media_type: string;
  size_bytes: number;
  sha256: string;
  source_session_id: string;
  source_session_title: string;
  source_agent_id: string | null;
  source_agent_version: number | null;
  created_at: string;
}

type Row = Omit<SavedArtifact, "size_bytes"> & { tenant_id: string; blob_key: string; search_text: string; bundle_json: string | null; size_bytes: number | string };
export type ArtifactAccess = ResourceAccessContext;
export type ArtifactListOptions = { q?: string; limit: number; afterId?: string };

const accessJoin = `FROM saved_artifacts a JOIN resource_access r
  ON r.tenant_id = a.tenant_id AND r.resource_id = a.id AND r.resource_type = 'artifact'`;

function publicArtifact({ blob_key: _blobKey, search_text: _searchText, tenant_id: _tenantId, bundle_json, size_bytes, ...artifact }: Row): SavedArtifact {
  return { ...artifact, size_bytes: Number(size_bytes), ...(bundle_json ? { bundle: JSON.parse(bundle_json) } : {}) };
}

/** Workspace-owned snapshots. Source Session deletion and output expiry never traverse these blobs. */
export class NodeArtifactLibrary {
  constructor(
    private readonly sql: SqlClient,
    private readonly blobs: BlobStore,
    private readonly source: NodeSessionArtifactStore,
  ) {}

  async ensureSchema(dialect: "postgres" | "sqlite" = "sqlite") {
    await this.sql.exec(`CREATE TABLE IF NOT EXISTS saved_artifacts (
      tenant_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
      filename TEXT NOT NULL, relative_path TEXT NOT NULL, media_type TEXT NOT NULL, size_bytes BIGINT NOT NULL, sha256 TEXT NOT NULL,
      source_session_id TEXT NOT NULL, source_session_title TEXT NOT NULL, source_agent_id TEXT, source_agent_version INTEGER,
      created_at TEXT NOT NULL, search_text TEXT NOT NULL, blob_key TEXT NOT NULL,
      PRIMARY KEY (tenant_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_saved_artifacts_list ON saved_artifacts (tenant_id, created_at, id);`);
    await ensureBundleColumn(this.sql, dialect, "saved_artifacts");
  }

  /** Match the Artifact policy before pagination or blob lookup. */
  private accessFilter(scope: ArtifactAccess, action: "read" | "use" = "read"): { sql: string; values: unknown[] } | null {
    if (!decideResourceAccess(scope, action, "artifact")) return null;
    if (scope.role === "admin" || scope.role === "owner") return { sql: "a.tenant_id = ?", values: [scope.tenantId] };
    return {
      sql: `a.tenant_id = ? AND r.migration_state = 'resolved' AND r.owner_type IS NOT NULL AND r.owner_id <> ''
        AND (r.visibility = 'workspace' OR (r.owner_type = ? AND r.owner_id = ?))`,
      values: [scope.tenantId, scope.principal.type, scope.principal.id],
    };
  }

  private async row(scope: ArtifactAccess, id: string): Promise<Row | null> {
    const filter = this.accessFilter(scope);
    if (!filter) return null;
    return this.sql.prepare(`SELECT a.* ${accessJoin} WHERE ${filter.sql} AND a.id = ?`)
      .bind(...filter.values, id).first<Row>();
  }

  async get(scope: ArtifactAccess, id: string): Promise<SavedArtifact | null> {
    const row = await this.row(scope, id);
    return row ? publicArtifact(row) : null;
  }

  async read(scope: ArtifactAccess, id: string) {
    const row = await this.row(scope, id);
    if (!row) return null;
    const blob = await this.blobs.get(row.blob_key);
    if (!blob) return null;
    if (blob.size !== Number(row.size_bytes)) {
      await blob.body.cancel().catch(() => undefined);
      return null;
    }
    return { artifact: publicArtifact(row), blob };
  }

  /** Read bytes only when the caller may use this saved Artifact as an input. */
  async readForUse(scope: ArtifactAccess, id: string) {
    const filter = this.accessFilter(scope, "use");
    if (!filter) return null;
    const row = await this.sql.prepare(`SELECT a.* ${accessJoin} WHERE ${filter.sql} AND a.id = ?`)
      .bind(...filter.values, id).first<Row>();
    if (!row) return null;
    const blob = await this.blobs.get(row.blob_key);
    if (!blob) return null;
    if (blob.size !== Number(row.size_bytes)) {
      await blob.body.cancel().catch(() => undefined);
      return null;
    }
    return { artifact: publicArtifact(row), blob };
  }

  async list(scope: ArtifactAccess, { q, limit, afterId }: ArtifactListOptions, action: "read" | "use" = "read") {
    const filter = this.accessFilter(scope, action);
    const empty = { data: [] as SavedArtifact[], has_more: false };
    if (!filter) return empty;
    const cursor = afterId ? await this.get(scope, afterId) : null;
    if (afterId && !cursor) return empty;
    const conditions = [filter.sql];
    const values = [...filter.values];
    if (q) {
      conditions.push("a.search_text LIKE ? ESCAPE '!'");
      values.push(`%${q.toLowerCase().replace(/[!%_]/g, "!$&")}%`);
    }
    if (cursor) {
      conditions.push("(a.created_at < ? OR (a.created_at = ? AND a.id < ?))");
      values.push(cursor.created_at, cursor.created_at, cursor.id);
    }
    const { results = [] } = await this.sql.prepare(`SELECT a.* ${accessJoin}
      WHERE ${conditions.join(" AND ")} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`)
      .bind(...values, limit + 1).all<Row>();
    const data = results.slice(0, limit).map(publicArtifact);
    return { data, has_more: results.length > limit, first_id: data[0]?.id, last_id: data.at(-1)?.id };
  }

  private async storedBlobKey(tenantId: string, id: string): Promise<string | undefined> {
    return (await this.sql.prepare("SELECT blob_key FROM saved_artifacts WHERE tenant_id = ? AND id = ?")
      .bind(tenantId, id).first<{ blob_key: string }>())?.blob_key;
  }

  /** The HTTP boundary authorizes reading source outputs before calling save. */
  async save(scope: ArtifactAccess, session: SessionRow, sourceId: string): Promise<SavedArtifact | null> {
    if (session.tenant_id !== scope.tenantId || !decideResourceAccess(scope, "create", "artifact")) return null;
    const source = await this.source.snapshot(scope.tenantId, session.id, sourceId);
    if (!source) return null;
    const { artifact: metadata, bytes } = source;
    const identity: unknown[] = [scope.tenantId, session.id, metadata.relative_path, metadata.sha256];
    if (metadata.bundle) identity.push(metadata.bundle);
    const id = `art_${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
    if (await this.storedBlobKey(scope.tenantId, id)) return this.get(scope, id);
    const artifact: SavedArtifact = {
      ...(metadata.bundle ? { bundle: metadata.bundle } : {}),
      id, kind: metadata.kind ?? (/\.zip$/i.test(metadata.filename) ? "bundle" : "file"), filename: metadata.filename, relative_path: metadata.relative_path,
      media_type: guessSessionOutputMime(metadata.filename), size_bytes: metadata.size_bytes, sha256: metadata.sha256,
      source_session_id: session.id, source_session_title: session.title,
      source_agent_id: session.agent_id ?? session.agent_snapshot?.id ?? null,
      source_agent_version: session.agent_snapshot?.version ?? null, created_at: new Date().toISOString(),
    };
    // Each attempt writes its own object before the transaction publishes the snapshot.
    const blobKey = `saved-artifacts/${id}/${randomUUID()}`;
    try {
      const uploaded = await this.blobs.put(blobKey, bytes);
      if (!uploaded || uploaded.size !== bytes.byteLength) throw new Error("Could not store Artifact bytes");
    } catch (error) {
      await this.blobs.delete(blobKey).catch(() => undefined);
      throw error;
    }
    const searchText = [artifact.filename, artifact.source_session_title, artifact.source_session_id, id].join("\n").toLowerCase();
    try {
      const [insert] = await this.sql.batch([
        this.sql.prepare(`INSERT INTO saved_artifacts (
          tenant_id, id, kind, filename, relative_path, media_type, size_bytes, sha256,
          source_session_id, source_session_title, source_agent_id, source_agent_version, created_at, search_text, blob_key, bundle_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tenant_id, id) DO NOTHING`)
          .bind(scope.tenantId, id, artifact.kind, artifact.filename, artifact.relative_path, artifact.media_type,
            artifact.size_bytes, artifact.sha256, session.id, session.title, artifact.source_agent_id, artifact.source_agent_version,
            artifact.created_at, searchText, blobKey, artifact.bundle ? JSON.stringify(artifact.bundle) : null),
        this.sql.prepare(`INSERT INTO resource_access (tenant_id, resource_type, resource_id, owner_type, owner_id, visibility, migration_state)
          SELECT tenant_id, 'artifact', id, ?, ?, 'private', 'resolved' FROM saved_artifacts WHERE tenant_id = ? AND id = ? AND blob_key = ?
          ON CONFLICT (tenant_id, resource_type, resource_id) DO NOTHING`)
          .bind(scope.principal.type, scope.principal.id, scope.tenantId, id, blobKey),
      ]);
      if (insert!.meta.changes > 0) return artifact;
    } catch (error) {
      // A disconnected SQL client may have committed before reporting failure.
      // Delete only when a different immutable blob is already the winner.
      const committed = await this.storedBlobKey(scope.tenantId, id).catch(() => undefined);
      if (committed === blobKey) return this.get(scope, id);
      if (!committed) throw error;
    }
    await this.blobs.delete(blobKey).catch(() => undefined);
    return this.get(scope, id);
  }
}
