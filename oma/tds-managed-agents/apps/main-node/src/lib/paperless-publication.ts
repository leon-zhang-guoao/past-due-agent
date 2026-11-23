import { resolvePaperlessCredential } from "./paperless-authority.js";
import { createHash, randomUUID } from "node:crypto";
import type { SqlClient } from "@open-managed-agents/sql-client";
import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import type { NodeSessionArtifactStore } from "./node-session-artifacts.js";
import { PaperlessConnectionStore, type PaperlessPrincipal } from "./paperless-connection-store.js";

export interface PublicationInput {
  artifact_id: string;
  connection_id: string;
  mode: "create";
  title?: string;
  tags?: number[];
  document_type?: number;
  custom_fields?: Record<string, string | number | boolean>;
  retry?: boolean;
}
export type PublicationStatus = "reconciling" | "pending" | "succeeded" | "failed" | "integrity_failed";
export interface Publication {
  id: string;
  artifact_id: string;
  connection_id: string;
  mode: "create";
  status: PublicationStatus;
  task_id: string | null;
  document_id: number | null;
  document_url: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}
type Row = Publication & { tenant_id: string; session_id: string; principal_type: string; principal_id: string; metadata_json: string; sha256: string; upload_filename: string | null };

export function validatePublication(raw: unknown): PublicationInput | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "Expected publication input";
  const v = raw as Record<string, unknown>;
  if (v.mode !== "create") return "Only mode=create is supported; adding a document version is unavailable";
  if (typeof v.artifact_id !== "string" || !/^artifact-[a-f0-9]{64}$/.test(v.artifact_id)) return "Invalid artifact ID";
  if (typeof v.connection_id !== "string" || !/^paperless_[a-f0-9-]{36}$/.test(v.connection_id)) return "Invalid connection ID";
  if (v.title !== undefined && (typeof v.title !== "string" || !v.title.trim() || v.title.length > 255)) return "Invalid title";
  if (v.tags !== undefined && (!Array.isArray(v.tags) || v.tags.length > 100 || !v.tags.every((n) => Number.isSafeInteger(n) && n > 0))) return "Invalid tags";
  if (v.document_type !== undefined && (!Number.isSafeInteger(v.document_type) || Number(v.document_type) < 1)) return "Invalid document type";
  if (v.custom_fields !== undefined && (typeof v.custom_fields !== "object" || v.custom_fields === null || Array.isArray(v.custom_fields) ||
    Object.keys(v.custom_fields).length > 100 || !Object.entries(v.custom_fields).every(([field, value]) =>
      /^[1-9]\d*$/.test(field) && Number.isSafeInteger(Number(field)) &&
      (typeof value === "string" && value.length <= 4096 || typeof value === "number" && Number.isFinite(value) || typeof value === "boolean")))) return "Invalid custom fields";
  if (v.retry !== undefined && typeof v.retry !== "boolean") return "Invalid retry";
  return v as unknown as PublicationInput;
}

/** Explicit, create-only publication. An uncertain POST is never retried automatically. */
export class PaperlessPublicationService {
  constructor(private readonly deps: { sql: SqlClient; artifacts: NodeSessionArtifactStore; connections: PaperlessConnectionStore;
    credentials: CredentialService; vaults: VaultService; allowedOrigins: readonly string[]; fetcher?: typeof fetch }) {}

  async ensureSchema() {
    await this.deps.sql.exec(`CREATE TABLE IF NOT EXISTS paperless_publications (
      tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, id TEXT NOT NULL, artifact_id TEXT NOT NULL,
      connection_id TEXT NOT NULL, mode TEXT NOT NULL, principal_type TEXT NOT NULL, principal_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL, sha256 TEXT NOT NULL, status TEXT NOT NULL, task_id TEXT,
      document_id INTEGER, document_url TEXT, error TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL,
      PRIMARY KEY (tenant_id, id), UNIQUE (tenant_id, session_id, artifact_id, connection_id, mode)
    )`);
    // Compatible expansion: older uncertain rows have no unique upload marker and stay unresolved.
    try { await this.deps.sql.exec("ALTER TABLE paperless_publications ADD COLUMN upload_filename TEXT"); }
    catch (error) { if (!/duplicate column|already exists/i.test(String(error))) throw error; }
  }
  private async row(tenantId: string, sessionId: string, id: string) {
    return this.deps.sql.prepare("SELECT * FROM paperless_publications WHERE tenant_id = ? AND session_id = ? AND id = ?")
      .bind(tenantId, sessionId, id).first<Row>();
  }
  private public(row: Row): Publication {
    return { id: row.id, artifact_id: row.artifact_id, connection_id: row.connection_id, mode: "create", status: row.status,
      task_id: row.task_id, document_id: row.document_id, document_url: row.document_url, error: row.error,
      created_at: row.created_at, updated_at: row.updated_at };
  }
  async list(tenantId: string, sessionId: string, principal: PaperlessPrincipal): Promise<Publication[]> {
    const rows = await this.deps.sql.prepare("SELECT * FROM paperless_publications WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC")
      .bind(tenantId, sessionId).all<Row>();
    return (rows.results ?? []).filter((row) => row.principal_type === principal.type && row.principal_id === principal.id).map((row) => this.public(row));
  }
  private async authority(tenantId: string, connectionId: string, principal: PaperlessPrincipal) {
    const entry = await this.deps.connections.get(tenantId, connectionId);
    if (!entry?.enabled || entry.health.state !== "reachable" || entry.health.api_version !== 10 || entry.health.publication !== "granted" || !entry.health.tasks ||
      !this.deps.allowedOrigins.includes(entry.url) || !entry.allowed_principals.some((p) => p.type === principal.type && p.id === principal.id))
      throw new Error("Paperless publication is not authorized or available");
    const token = await resolvePaperlessCredential(this.deps, tenantId, entry);
    if (!token) throw new Error("Paperless credential unavailable");
    return { origin: entry.url, token };
  }
  private async update(row: Row, patch: Partial<Row>): Promise<Row> {
    const next = { ...row, ...patch, updated_at: Math.max(Date.now(), row.updated_at + 1) };
    const result = await this.deps.sql.prepare("UPDATE paperless_publications SET status=?, task_id=?, document_id=?, document_url=?, error=?, updated_at=?, upload_filename=? WHERE tenant_id=? AND id=? AND updated_at=?")
      .bind(next.status, next.task_id, next.document_id, next.document_url, next.error, next.updated_at, next.upload_filename, row.tenant_id, row.id, row.updated_at).run();
    return result.meta.changes === 1 ? next : (await this.row(row.tenant_id, row.session_id, row.id))!;
  }
  async publish(tenantId: string, sessionId: string, principal: PaperlessPrincipal, input: PublicationInput): Promise<Publication> {
    const authority = await this.authority(tenantId, input.connection_id, principal);
    const artifact = (await this.deps.artifacts.list(tenantId, sessionId)).find((a) => a.id === input.artifact_id);
    if (!artifact || artifact.collection_status !== "complete") throw new Error("Complete, unexpired Session artifact required");
    const bytes = await this.deps.artifacts.read(tenantId, sessionId, input.artifact_id);
    if (!bytes) throw new Error("Session artifact bytes failed integrity verification");
    const existing = await this.deps.sql.prepare("SELECT * FROM paperless_publications WHERE tenant_id=? AND session_id=? AND artifact_id=? AND connection_id=? AND mode='create'")
      .bind(tenantId, sessionId, input.artifact_id, input.connection_id).first<Row>();
    const metadata = JSON.stringify({ title: input.title ?? null, tags: input.tags ?? [], document_type: input.document_type ?? null, custom_fields: input.custom_fields ?? {} });
    if (existing) {
      if (existing.sha256 !== artifact.sha256 || existing.metadata_json !== metadata || existing.principal_type !== principal.type || existing.principal_id !== principal.id) throw new Error("Publication already exists with different authority or metadata");
      if (!input.retry || existing.status !== "failed") return this.public(existing);
    }
    const now = Math.max(Date.now(), (existing?.updated_at ?? 0) + 1);
    const uploadFilename = `oma-${randomUUID()}-${artifact.filename.slice(-180)}`;
    let row: Row = existing ?? { tenant_id: tenantId, session_id: sessionId, id: `publication_${randomUUID()}`, artifact_id: input.artifact_id,
      connection_id: input.connection_id, mode: "create", principal_type: principal.type, principal_id: principal.id, metadata_json: metadata,
      upload_filename: uploadFilename, sha256: artifact.sha256, status: "reconciling", task_id: null, document_id: null, document_url: null, error: null, created_at: now, updated_at: now };
    if (!existing) {
      try { await this.deps.sql.prepare("INSERT INTO paperless_publications (tenant_id, session_id, id, artifact_id, connection_id, mode, principal_type, principal_id, metadata_json, sha256, status, task_id, document_id, document_url, error, created_at, updated_at, upload_filename) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(row.tenant_id,row.session_id,row.id,row.artifact_id,row.connection_id,row.mode,row.principal_type,row.principal_id,row.metadata_json,row.sha256,row.status,row.task_id,row.document_id,row.document_url,row.error,row.created_at,row.updated_at,row.upload_filename).run(); }
      catch (error) {
        if (!/unique|duplicate/i.test(String(error))) throw error;
        const winner = await this.deps.sql.prepare("SELECT * FROM paperless_publications WHERE tenant_id=? AND session_id=? AND artifact_id=? AND connection_id=? AND mode='create'")
          .bind(tenantId, sessionId, input.artifact_id, input.connection_id).first<Row>();
        if (!winner) throw error;
        if (winner.metadata_json !== metadata || winner.principal_type !== principal.type || winner.principal_id !== principal.id) {
          throw new Error("Publication already exists with different authority or metadata");
        }
        return this.public(winner);
      }
    } else {
      const claim = await this.deps.sql.prepare("UPDATE paperless_publications SET status='reconciling', error=NULL, task_id=NULL, upload_filename=?, updated_at=? WHERE tenant_id=? AND id=? AND status='failed' AND updated_at=?")
        .bind(uploadFilename, now, tenantId, row.id, row.updated_at).run();
      if (claim.meta.changes !== 1) return this.public((await this.row(tenantId, sessionId, row.id))!);
      row = { ...row, status: "reconciling", error: null, task_id: null, upload_filename: uploadFilename, updated_at: now };
    }
    const form = new FormData();
    form.append("document", new Blob([await new Response(bytes.body).arrayBuffer()], { type: "application/octet-stream" }), row.upload_filename!);
    // Keep the user-facing title independent of the transport correlation marker.
    form.append("title", input.title ?? (artifact.filename.replace(/\.[^.]+$/, "") || artifact.filename));
    for (const tag of input.tags ?? []) form.append("tags", String(tag));
    if (input.document_type) form.append("document_type", String(input.document_type));
    if (input.custom_fields && Object.keys(input.custom_fields).length) form.append("custom_fields", JSON.stringify(input.custom_fields));
    try {
      const response = await (this.deps.fetcher ?? fetch)(`${authority.origin}/api/documents/post_document/`, {
        method: "POST", headers: { authorization: `Token ${authority.token}`, accept: "application/json; version=10" },
        body: form, redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      if (response.status >= 500) return this.public(await this.update(row, { status: "reconciling", error: `Paperless upload outcome uncertain (${response.status}); reconcile before retry` }));
      if (response.status !== 200) return this.public(await this.update(row, { status: "failed", error: `Paperless upload rejected (${response.status})` }));
      const task = (await response.text()).replace(/^"|"$/g, "").trim();
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(task)) return this.public(await this.update(row, { status: "reconciling", error: "Upload accepted without a valid task UUID" }));
      return this.public(await this.update(row, { status: "pending", task_id: task }));
    } catch {
      return this.public(await this.update(row, { status: "reconciling", error: "Upload outcome uncertain; reconcile before retry" }));
    }
  }
  async retrieve(tenantId: string, sessionId: string, principal: PaperlessPrincipal, id: string): Promise<Publication | null> {
    let row = await this.row(tenantId, sessionId, id);
    if (!row) return null;
    if (row.principal_type !== principal.type || row.principal_id !== principal.id) throw new Error("Publication principal differs");
    if (row.status !== "pending" && row.status !== "reconciling") return this.public(row);
    const { origin, token } = await this.authority(tenantId, row.connection_id, principal);
    try {
      if (!row.task_id) {
        // Read-only reconciliation survives staging expiry: this row retains the
        // upload's trusted SHA and unique marker; success still verifies original bytes.
        if (!row.upload_filename) return this.public(await this.update(row, { error: "Upload unresolved: legacy upload has no unique destination marker; operator investigation required; do not retry" }));
        const matches: Array<{ task_id: string }> = [];
        let complete = false;
        // API v10 exposes input_data.filename, not the v9 task_file_name field.
        // Never infer non-acceptance from absence: tasks may be hidden, pending or expired.
        const deadline = Date.now() + 15_000;
        for (let page = 1; page <= 20 && Date.now() < deadline; page++) {
          const response = await (this.deps.fetcher ?? fetch)(`${origin}/api/tasks/?page_size=100&page=${page}`, {
            headers: { authorization: `Token ${token}`, accept: "application/json; version=10" }, redirect: "error", signal: AbortSignal.timeout(Math.max(1, Math.min(5000, deadline - Date.now()))),
          });
          if (!response.ok || response.headers.get("x-api-version") !== "10") throw new Error("Task unavailable");
          const body = await response.json() as { results?: Array<{ task_id?: string; input_data?: { filename?: string } }>; next?: string | null };
          if (!Array.isArray(body.results)) throw new Error("Invalid task list");
          for (const task of body.results) if (task.input_data?.filename === row.upload_filename && task.task_id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(task.task_id)) matches.push({ task_id: task.task_id });
          if (body.next === null) { complete = true; break; }
        }
        if (!complete || matches.length !== 1) return this.public(await this.update(row, { error: "Upload unresolved: destination task absent, ambiguous or scan incomplete; operator investigation required; do not retry" }));
        row = await this.update(row, { task_id: matches[0]!.task_id, status: "pending", error: null });
      }
      const response = await (this.deps.fetcher ?? fetch)(`${origin}/api/tasks/?task_id=${encodeURIComponent(row.task_id!)}`, {
        headers: { authorization: `Token ${token}`, accept: "application/json; version=10" }, redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok || response.headers.get("x-api-version") !== "10") throw new Error("Task unavailable");
      const body = await response.json() as { results?: Array<{ task_id?: string; status?: string; result_data?: { document_id?: number } }> };
      const task = body.results?.find((t) => t.task_id === row!.task_id);
      if (!task) return this.public(await this.update(row, { status: "reconciling", error: "Paperless task is no longer visible" }));
      if (task.status === "failure" || task.status === "revoked") return this.public(await this.update(row, { status: "failed", error: `Paperless task ${task.status}` }));
      if (task.status !== "success") return this.public(row);
      const documentId = task.result_data?.document_id;
      if (!Number.isSafeInteger(documentId) || !documentId || documentId < 1) return this.public(await this.update(row, { status: "reconciling", error: "Task succeeded without a document ID" }));
      const original = await (this.deps.fetcher ?? fetch)(`${origin}/api/documents/${documentId}/download/?original=true`, {
        headers: { authorization: `Token ${token}` }, redirect: "error", signal: AbortSignal.timeout(30_000),
      });
      if (!original.ok || !original.body) throw new Error("Published original unavailable");
      const hash = createHash("sha256");
      for await (const chunk of original.body as unknown as AsyncIterable<Uint8Array>) hash.update(chunk);
      if (hash.digest("hex") !== row.sha256) return this.public(await this.update(row, { status: "integrity_failed", document_id: documentId, document_url: `${origin}/documents/${documentId}/details`, error: "Published original checksum differs" }));
      row = await this.update(row, { status: "succeeded", document_id: documentId, document_url: `${origin}/documents/${documentId}/details`, error: null });
      return this.public(row);
    } catch {
      return this.public(await this.update(row, { status: "reconciling", error: "Paperless task or original unavailable; reconcile before retry" }));
    }
  }
}
