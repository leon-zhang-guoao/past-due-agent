import type { Client } from "../client.js";
import type { FileRecord, ResourceVisibility } from "../types.js";
import type { ResourceAccessMetadata } from "./access.js";

export interface ListFilesOptions {
  scope?: "workspace";
  scope_id?: string;
  /** Case-insensitive substring match on filename, applied before pagination. */
  q?: string;
  limit?: number;
  before_id?: string;
  after_id?: string;
  order?: "asc" | "desc";
}

export interface CreateFileInput {
  file: Blob;
  filename?: string;
  visibility?: ResourceVisibility;
  scope_id?: string;
  downloadable?: boolean;
}

/** Public FileRecord, including access projections when resource access is enabled. */
export type FileMetadata = FileRecord & ResourceAccessMetadata;

export class FilesResource {
  constructor(private readonly client: Client) {}

  async create(input: CreateFileInput): Promise<FileMetadata> {
    const body = new FormData();
    if (input.filename === undefined) body.append("file", input.file);
    else body.append("file", input.file, input.filename);
    if (input.visibility !== undefined) body.append("visibility", input.visibility);
    if (input.scope_id !== undefined) body.append("scope_id", input.scope_id);
    if (input.downloadable !== undefined) body.append("downloadable", String(input.downloadable));
    const response = await this.client.raw("POST", "/v1/files", { body });
    return response.json() as Promise<FileMetadata>;
  }

  async list(opts: ListFilesOptions = {}): Promise<{
    data: FileMetadata[];
    has_more: boolean;
    first_id?: string;
    last_id?: string;
  }> {
    return this.client.request("GET", "/v1/files", {
      query: opts as Record<string, string | number | boolean | undefined>,
    });
  }

  async retrieve(fileId: string): Promise<FileMetadata> {
    return this.client.request("GET", `/v1/files/${fileId}`);
  }

  /** Read the original bytes. Files with downloadable=false return HTTP 403. */
  async content(fileId: string): Promise<Response> {
    return this.client.raw("GET", `/v1/files/${encodeURIComponent(fileId)}/content`);
  }

  /** Alias for content(), preserving response headers and streaming bytes. */
  async download(fileId: string): Promise<Response> {
    return this.content(fileId);
  }

  async delete(fileId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/files/${fileId}`);
  }
}
