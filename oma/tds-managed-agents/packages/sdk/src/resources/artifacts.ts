import type { Client } from "../client.js";

import type { ArtifactBundleManifest, ArtifactPreviewGrant } from "../generated/api-types.js";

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

export interface ListArtifactsOptions {
  /** Case-insensitive search by filename, source Session title or ID, or Artifact ID. */
  q?: string;
  /** Page size from 1 to 100, default 50. */
  limit?: number;
  after_id?: string;
}

export interface ListArtifactsResponse {
  data: SavedArtifact[];
  has_more: boolean;
  first_id?: string;
  last_id?: string;
}

export class ArtifactsResource {
  constructor(private readonly client: Client) {}

  /** Save a verified, unexpired collected output. Repeated saves return the same accessible snapshot. */
  save(sessionId: string, collectedArtifactId: string): Promise<SavedArtifact> {
    return this.client.request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/artifacts/${encodeURIComponent(collectedArtifactId)}/save`);
  }

  list({ q, limit, after_id }: ListArtifactsOptions = {}): Promise<ListArtifactsResponse> {
    return this.client.request("GET", "/v1/artifacts", { query: { q, limit, after_id } });
  }

  /** List Saved Artifacts the caller can use as inputs, such as Session Branch baselines. */
  listUsable({ q, limit, after_id }: ListArtifactsOptions = {}): Promise<ListArtifactsResponse> {
    return this.client.request("GET", "/v1/artifacts", { query: { q, limit, after_id, use: true } });
  }

  /** Issue a preview grant for a saved Artifact the caller can read. */
  preview(artifactId: string): Promise<ArtifactPreviewGrant> {
    return this.client.request("POST", `/v1/artifacts/${encodeURIComponent(artifactId)}/preview`);
  }

  /** Read the original file or Bundle ZIP and its attachment headers. */
  download(artifactId: string): Promise<Response> {
    return this.client.raw("GET", `/v1/artifacts/${encodeURIComponent(artifactId)}/download`);
  }
}
