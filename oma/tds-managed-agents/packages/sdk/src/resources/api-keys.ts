import type { Client } from "../client.js";

export type ApiKeyRole = "member" | "operator" | "admin";
export interface ApiKeyMetadata {
  id: string;
  name: string;
  prefix: string;
  created_at: string;
  source?: string;
  role?: ApiKeyRole | null;
}
export interface CreatedApiKey extends ApiKeyMetadata { key: string; role: ApiKeyRole; }

/** Workspace API-key management. The plaintext key is returned only by create(). */
export class ApiKeysResource {
  constructor(private readonly client: Client) {}
  async create(input: { name?: string; role?: ApiKeyRole } = {}): Promise<CreatedApiKey> {
    return this.client.request("POST", "/v1/api_keys", { body: input });
  }
  async list(): Promise<{ data: ApiKeyMetadata[] }> {
    return this.client.request("GET", "/v1/api_keys");
  }
  async updateRole(id: string, role: ApiKeyRole): Promise<{ id: string; role: ApiKeyRole }> {
    return this.client.request("PATCH", `/v1/api_keys/${id}`, { body: { role } });
  }
  async delete(id: string): Promise<void> {
    await this.client.request("DELETE", `/v1/api_keys/${id}`);
  }
}
