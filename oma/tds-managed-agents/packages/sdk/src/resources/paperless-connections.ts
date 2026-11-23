import type { Client } from "../client.js";

export interface PaperlessPrincipal {
  type: "user" | "api_key";
  id: string;
}
export interface PaperlessConnectionHealth {
  state: "configured" | "authorized" | "reachable" | "failed";
  api_version: number | null;
  server_version: string | null;
  documents: boolean;
  tasks: boolean;
  publication: "granted" | "denied" | "unknown";
  checked_at: number | null;
  message: string | null;
}
export interface PaperlessConnection {
  id: string;
  name: string;
  url: string;
  approved_scope: string;
  vault_id: string;
  credential_id: string;
  allowed_principals: PaperlessPrincipal[];
  enabled: boolean;
  health: PaperlessConnectionHealth;
}
export type PaperlessConnectionInput = Omit<PaperlessConnection, "id" | "health" | "enabled"> & { enabled?: boolean };
export type AvailablePaperlessConnection = Pick<PaperlessConnection, "id" | "name" | "url" | "approved_scope" | "enabled" | "health">;

export interface PaperlessDocumentSummary {
  id: number;
  title: string;
  created: string;
  modified: string;
  original_file_name: string | null;
  archive_file_name: string | null;
  search_hit: { score: number; highlights: string | null; note_highlights: string | null; rank: number } | null;
  versions: Array<{ id: number; added: string; version_label: string | null; checksum: string; is_root: boolean }>;
}
export interface PaperlessFileVariant {
  filename: string;
  media_type: string;
  size_bytes: number;
  checksum: string;
  selectable: boolean;
  reason?: string;
}
export interface PaperlessDocumentDetail {
  document: PaperlessDocumentSummary;
  version_id: number;
  original: PaperlessFileVariant;
  archive: PaperlessFileVariant | null;
}
export interface PaperlessDocumentPage {
  count: number;
  next_page: number | null;
  previous_page: number | null;
  results: PaperlessDocumentSummary[];
}
export interface PaperlessSearchOptions {
  page?: number;
  page_size?: number;
  /** Paperless simple title/content search; distinct from its full-text query syntax. */
  text?: string;
  title_search?: string;
  query?: string;
}

/** Workspace administrator API. The credential remains in an OMA Vault. */
export class PaperlessConnectionsResource {
  constructor(private readonly client: Client) {}
  list(): Promise<{ data: PaperlessConnection[] }> {
    return this.client.request("GET", "/v1/paperless-connections");
  }
  /** Only connections currently verified and explicitly approved for this principal. */
  listAvailable(): Promise<{ data: AvailablePaperlessConnection[] }> {
    return this.client.request("GET", "/v1/paperless-connections/available");
  }
  /** Search with the connection's approved Paperless service identity. Results are not a bind grant. */
  searchDocuments(connectionId: string, options: PaperlessSearchOptions = {}): Promise<PaperlessDocumentPage> {
    return this.client.request("GET", `/v1/paperless-connections/${encodeURIComponent(connectionId)}/documents`, { query: { ...options } });
  }
  /** Inspect a concrete version and its available file variants before binding. */
  retrieveDocument(connectionId: string, documentId: number, versionId: number): Promise<PaperlessDocumentDetail> {
    return this.client.request("GET", `/v1/paperless-connections/${encodeURIComponent(connectionId)}/documents/${documentId}`, { query: { version: versionId } });
  }
  retrieve(id: string): Promise<PaperlessConnection> {
    return this.client.request("GET", `/v1/paperless-connections/${encodeURIComponent(id)}`);
  }
  create(input: PaperlessConnectionInput): Promise<PaperlessConnection> {
    return this.client.request("POST", "/v1/paperless-connections", { body: input });
  }
  update(id: string, input: PaperlessConnectionInput): Promise<PaperlessConnection> {
    return this.client.request("PUT", `/v1/paperless-connections/${encodeURIComponent(id)}`, { body: input });
  }
  disable(id: string): Promise<PaperlessConnection> {
    return this.client.request("POST", `/v1/paperless-connections/${encodeURIComponent(id)}/disable`);
  }
  verify(id: string): Promise<PaperlessConnection> {
    return this.client.request("POST", `/v1/paperless-connections/${encodeURIComponent(id)}/verify`);
  }
}
