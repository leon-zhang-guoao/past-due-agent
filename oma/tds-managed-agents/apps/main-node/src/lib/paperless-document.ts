import { resolvePaperlessCredential } from "./paperless-authority.js";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";
import { PaperlessConnectionStore, type PaperlessPrincipal } from "./paperless-connection-store.js";

export interface PaperlessDocumentInput {
  type: "paperless_document";
  connection_id: string;
  document_id: number;
  version_id: number;
  variant: "original" | "archive";
  mount_path?: string;
  /** Optional browser precondition; prevents binding bytes that changed after detail was shown. */
  expected_checksum?: string;
}

export class PaperlessSelectionConflict extends Error {
  override name = "PaperlessSelectionConflict";
}

export interface PaperlessSearchOptions {
  page?: number;
  page_size?: number;
  text?: string;
  title_search?: string;
  query?: string;
}

const selectable = (size: unknown) => typeof size === "number" && Number.isSafeInteger(size) && size >= 0 && size <= MAX_DOCUMENT_BYTES;

function summary(raw: Record<string, unknown>) {
  const versions = Array.isArray(raw.versions) ? raw.versions : [];
  return {
    id: raw.id, title: raw.title, created: raw.created, modified: raw.modified,
    original_file_name: raw.original_file_name ?? null, archive_file_name: raw.archive_file_name ?? null,
    search_hit: raw.__search_hit__ ?? null,
    versions: versions.map((version: Record<string, unknown>) => ({
      id: version.id, added: version.added, version_label: version.version_label ?? null,
      checksum: version.checksum, is_root: version.is_root,
    })),
  };
}

export interface PinnedPaperlessDocument extends PaperlessDocumentInput {
  bound_principal: PaperlessPrincipal;
  filename: string;
  media_type: string;
  size_bytes: number;
  checksum: string;
}

const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024; // external worker batch-write contract

/** Document bytes stay on the server until a sandbox requests them. No durable OMA File is created. */
export class PaperlessDocumentService {
  constructor(private readonly deps: {
    connections: PaperlessConnectionStore;
    credentials: CredentialService;
    vaults: VaultService;
    allowedOrigins: readonly string[];
    fetcher?: typeof fetch;
  }) {}

  private async authority(tenantId: string, connectionId: string, principal: PaperlessPrincipal) {
    const connection = await this.deps.connections.get(tenantId, connectionId);
    if (!connection || !connection.enabled || !this.deps.allowedOrigins.includes(connection.url) ||
      !connection.health.documents || connection.health.api_version !== 10 ||
      !principal || !connection.allowed_principals.some((allowed) => allowed.type === principal.type && allowed.id === principal.id)) {
      throw new Error("Paperless connection is unavailable or not authorized");
    }
    const token = await resolvePaperlessCredential(this.deps, tenantId, connection);
    if (!token) throw new Error("Paperless credential unavailable");
    return { origin: connection.url, token };
  }

  /** Search authority is checked on every MCP request, including tool discovery. */
  async authorizeSearch(tenantId: string, connectionId: string, principals: PaperlessPrincipal[]): Promise<void> {
    if (!principals.length) throw new Error("Paperless connection is unavailable or not authorized");
    for (const principal of principals) await this.authority(tenantId, connectionId, principal);
  }

  async search(tenantId: string, connectionId: string, principal: PaperlessPrincipal, query: string): Promise<unknown> {
    if (typeof query !== "string" || !query.trim() || query.length > 200) throw new Error("Search query must be 1–200 characters");
    const params = new URLSearchParams({ query: query.trim(), page_size: "20" });
    const payload = await (await this.get(tenantId, connectionId, `/api/documents/?${params}`, principal)).json() as { results?: unknown[] };
    if (!Array.isArray(payload.results)) throw new Error("Paperless search response is invalid");
    return { results: payload.results.map(safeDocumentMetadata) };
  }

  async metadata(tenantId: string, connectionId: string, principal: PaperlessPrincipal, documentId: number): Promise<unknown> {
    if (!Number.isSafeInteger(documentId) || documentId < 1) throw new Error("A positive document ID is required");
    const payload = await (await this.get(tenantId, connectionId, `/api/documents/${documentId}/`, principal)).json();
    return safeDocumentMetadata(payload);
  }

  private async get(tenantId: string, connectionId: string, path: string, principal: PaperlessPrincipal, binary = false): Promise<Response> {
    const { origin, token } = await this.authority(tenantId, connectionId, principal);
    const response = await (this.deps.fetcher ?? fetch)(`${origin}${path}`, {
      headers: { authorization: `Token ${token}`, ...(binary ? {} : { accept: "application/json; version=10" }) },
      redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Paperless document request failed (${response.status})`);
    if (!binary && response.headers.get("x-api-version") !== "10") throw new Error("Paperless API version changed");
    return response;
  }

  async browse(tenantId: string, principal: PaperlessPrincipal, connectionId: string, options: PaperlessSearchOptions) {
    const page = options.page ?? 1;
    const pageSize = options.page_size ?? 25;
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100 ||
      [options.text, options.title_search, options.query].some((value) => value !== undefined && (typeof value !== "string" || value.length > 500))) {
      throw new Error("Invalid Paperless search options");
    }
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    for (const key of ["text", "title_search", "query"] as const) {
      if (options[key]) params.set(key, options[key]);
    }
    const raw = await (await this.get(tenantId, connectionId, `/api/documents/?${params}`, principal)).json() as Record<string, unknown>;
    if (!Number.isSafeInteger(raw.count) || !Array.isArray(raw.results)) throw new Error("Invalid Paperless search response");
    // Paperless sends absolute upstream URLs. Only expose page numbers to clients.
    const pageOf = (value: unknown): number | null => {
      if (value === null) return null;
      if (typeof value !== "string") throw new Error("Invalid Paperless pagination response");
      const result = new URL(value);
      if (result.pathname !== "/api/documents/") throw new Error("Invalid Paperless pagination response");
      // Paperless omits `page` when linking back to its first page.
      const parsed = result.searchParams.has("page") ? Number(result.searchParams.get("page")) : 1;
      if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error("Invalid Paperless pagination response");
      return parsed;
    };
    return { count: raw.count as number, next_page: pageOf(raw.next), previous_page: pageOf(raw.previous),
      results: raw.results.map((item: Record<string, unknown>) => summary(item)) };
  }

  async detail(tenantId: string, principal: PaperlessPrincipal, connectionId: string, documentId: number, versionId: number) {
    if (!Number.isSafeInteger(documentId) || documentId < 1 || !Number.isSafeInteger(versionId) || versionId < 1) {
      throw new Error("A document and concrete version are required");
    }
    const base = `/api/documents/${documentId}/`;
    const document = await (await this.get(tenantId, connectionId, base, principal)).json() as Record<string, unknown>;
    if (document.id !== documentId || !Array.isArray(document.versions) ||
      !document.versions.some((version: Record<string, unknown>) => version.id === versionId)) {
      throw new Error("Paperless document version is unavailable");
    }
    const metadata = await (await this.get(tenantId, connectionId, `${base}metadata/?version=${versionId}`, principal)).json() as Record<string, unknown>;
    const variant = (kind: "original" | "archive") => {
      const original = kind === "original";
      const filename = metadata[original ? "original_filename" : "archive_media_filename"];
      const mediaType = original ? metadata.original_mime_type : "application/pdf";
      const size = metadata[original ? "original_size" : "archive_size"];
      const checksum = metadata[original ? "original_checksum" : "archive_checksum"];
      if (typeof filename !== "string" || typeof mediaType !== "string" || typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum) ||
        typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new Error("Paperless document metadata is incomplete");
      return { filename, media_type: mediaType, size_bytes: size, checksum, selectable: selectable(size),
        ...(!selectable(size) ? { reason: "Exceeds the 4 MiB input limit" } : {}) };
    };
    return { document: summary(document), version_id: versionId, original: variant("original"),
      archive: metadata.has_archive_version === true ? variant("archive") : null };
  }

  async resolve(tenantId: string, principal: PaperlessPrincipal | undefined, input: PaperlessDocumentInput): Promise<PinnedPaperlessDocument> {
    if (!principal || typeof input.connection_id !== "string" || !input.connection_id ||
      input.mount_path !== undefined && typeof input.mount_path !== "string" ||
      input.expected_checksum !== undefined && (typeof input.expected_checksum !== "string" || !/^[a-f0-9]{64}$/.test(input.expected_checksum)) ||
      !Number.isSafeInteger(input.document_id) || input.document_id < 1 ||
      !Number.isSafeInteger(input.version_id) || input.version_id < 1 || !["original", "archive"].includes(input.variant)) {
      throw new Error("A connection, document, concrete version and variant are required");
    }
    const base = `/api/documents/${input.document_id}/`;
    const document = await (await this.get(tenantId, input.connection_id, base, principal)).json() as {
      id?: number; versions?: Array<{ id: number; checksum?: string }>;
    };
    const selectedVersion = document.versions?.find((version) => version.id === input.version_id);
    if (document.id !== input.document_id || !selectedVersion) {
      throw new Error("Paperless document version is unavailable");
    }
    const metadata = await (await this.get(tenantId, input.connection_id, `${base}metadata/?version=${input.version_id}`, principal)).json() as Record<string, unknown>;
    const original = input.variant === "original";
    if (!original && metadata.has_archive_version !== true) throw new Error("Paperless archive variant is unavailable");
    const checksum = metadata[original ? "original_checksum" : "archive_checksum"];
    const size = metadata[original ? "original_size" : "archive_size"];
    const filename = metadata[original ? "original_filename" : "archive_media_filename"];
    const mediaType = original ? metadata.original_mime_type : "application/pdf";
    if (typeof checksum !== "string" || !/^[a-f0-9]{64}$/.test(checksum) ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_DOCUMENT_BYTES ||
      typeof filename !== "string" || !filename || typeof mediaType !== "string" || !mediaType) {
      throw new Error("Paperless document metadata is incomplete or exceeds the 4 MiB input limit");
    }
    if (original && selectedVersion.checksum !== checksum) throw new Error("Paperless version checksum differs from metadata");
    if (input.expected_checksum !== undefined && input.expected_checksum !== checksum) {
      throw new PaperlessSelectionConflict("Paperless source changed since selection; refresh the document details and select again");
    }
    const safeName = basename(filename.replace(/\\/g, "/"));
    if (!safeName || safeName === "." || safeName === "..") throw new Error("Paperless filename is invalid");
    const defaultPath = `/sandbox/session/resources/paperless/${input.connection_id}/${input.document_id}/${input.version_id}/${input.variant}/${safeName}`;
    const path = input.mount_path ?? defaultPath;
    if (!path.startsWith("/sandbox/session/resources/") || path.split("/").some((segment) => segment === ".." || segment === ".")) {
      throw new Error("Paperless mount path must be inside /sandbox/session/resources");
    }
    const { expected_checksum: _expected, ...resource } = input;
    return { ...resource, mount_path: path, bound_principal: principal, filename: safeName, media_type: mediaType, size_bytes: size, checksum };
  }

  async bytes(tenantId: string, pinned: PinnedPaperlessDocument): Promise<Uint8Array> {
    const base = `/api/documents/${pinned.document_id}/`;
    const document = await (await this.get(tenantId, pinned.connection_id, base, pinned.bound_principal)).json() as { versions?: Array<{ id: number }> };
    if (!document.versions?.some((version) => version.id === pinned.version_id)) throw new Error("Pinned Paperless version disappeared");
    const metadata = await (await this.get(tenantId, pinned.connection_id, `${base}metadata/?version=${pinned.version_id}`, pinned.bound_principal)).json() as Record<string, unknown>;
    if (metadata[pinned.variant === "original" ? "original_checksum" : "archive_checksum"] !== pinned.checksum) {
      throw new Error("Pinned Paperless checksum changed");
    }
    const variant = pinned.variant === "original" ? "&original=true" : "";
    const response = await this.get(tenantId, pinned.connection_id, `${base}download/?version=${pinned.version_id}${variant}`, pinned.bound_principal, true);
    if (Number(response.headers.get("content-length")) > MAX_DOCUMENT_BYTES) throw new Error("Paperless download exceeds the 4 MiB input limit");
    if (!response.body) throw new Error("Paperless download has no body");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_DOCUMENT_BYTES) { await reader.cancel(); throw new Error("Paperless download exceeds the 4 MiB input limit"); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    if (bytes.byteLength !== pinned.size_bytes || createHash("sha256").update(bytes).digest("hex") !== pinned.checksum) {
      throw new Error("Pinned Paperless bytes failed integrity verification");
    }
    return bytes;
  }
}

function safeDocumentMetadata(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Paperless document response is invalid");
  const row = input as Record<string, unknown>;
  if (!Number.isSafeInteger(row.id) || Number(row.id) < 1) throw new Error("Paperless document response is invalid");
  const safe: Record<string, unknown> = { id: row.id };
  for (const key of ["title", "created", "modified", "correspondent", "document_type"] as const) {
    if (typeof row[key] === "string" || typeof row[key] === "number" || row[key] === null) safe[key] = row[key];
  }
  if (Array.isArray(row.tags)) safe.tags = row.tags.filter((tag) => typeof tag === "number" || typeof tag === "string").slice(0, 100);
  if (Array.isArray(row.versions)) safe.versions = row.versions.flatMap((version) =>
    version && typeof version === "object" && Number.isSafeInteger((version as { id?: unknown }).id)
      ? [{ id: (version as { id: number }).id }] : []);
  return safe;
}
