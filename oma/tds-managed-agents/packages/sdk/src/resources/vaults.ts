import type { Client } from "../client.js";
import type { CredentialAuth, CredentialConfig, PaginatedResponse, ResourceVisibility, VaultConfig } from "../types.js";

import type { ResourceAccessMetadata } from "./access.js";

export type Vault = VaultConfig & ResourceAccessMetadata;
export type Credential = CredentialConfig;

export interface CreateVaultInput { name: string; visibility?: ResourceVisibility; }
export interface UpdateVaultInput { name?: string; display_name?: string; }
export interface ListVaultsOptions {
  limit?: number;
  page?: string;
  cursor?: string;
  include_archived?: boolean;
  status?: "active" | "archived" | "any";
  session_attachable?: boolean;
  created_after?: string;
  created_before?: string;
}
export interface CreateCredentialInput { display_name: string; auth: CredentialAuth; }
export interface UpdateCredentialInput { display_name?: string; auth?: Partial<CredentialAuth>; }

/** OMA credential vaults. Read responses are server-sanitized and never contain secrets. */
export class VaultsResource {
  readonly credentials: VaultCredentialsResource;

  constructor(private readonly client: Client) {
    this.credentials = new VaultCredentialsResource(client);
  }

  async create(input: CreateVaultInput): Promise<Vault> {
    return this.client.request("POST", "/v1/vaults", { body: input });
  }

  async list(opts: ListVaultsOptions = {}): Promise<PaginatedResponse<Vault>> {
    return this.client.request("GET", "/v1/vaults", {
      query: opts as Record<string, string | number | boolean | undefined>,
    });
  }

  async retrieve(vaultId: string): Promise<Vault> {
    return this.client.request("GET", `/v1/vaults/${vaultId}`);
  }

  async update(vaultId: string, input: UpdateVaultInput): Promise<Vault> {
    return this.client.request("PUT", `/v1/vaults/${vaultId}`, { body: input });
  }

  async archive(vaultId: string): Promise<Vault> {
    return this.client.request("POST", `/v1/vaults/${vaultId}/archive`);
  }

  async delete(vaultId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/vaults/${vaultId}`);
  }
}

export class VaultCredentialsResource {
  constructor(private readonly client: Client) {}

  async create(vaultId: string, input: CreateCredentialInput): Promise<Credential> {
    return this.client.request("POST", `/v1/vaults/${vaultId}/credentials`, { body: input });
  }

  async list(vaultId: string): Promise<{ data: Credential[] }> {
    return this.client.request("GET", `/v1/vaults/${vaultId}/credentials`);
  }

  async retrieve(vaultId: string, credentialId: string): Promise<Credential> {
    return this.client.request("GET", `/v1/vaults/${vaultId}/credentials/${credentialId}`);
  }

  async update(vaultId: string, credentialId: string, input: UpdateCredentialInput): Promise<Credential> {
    return this.client.request("POST", `/v1/vaults/${vaultId}/credentials/${credentialId}`, { body: input });
  }

  async validateMcpOAuth(vaultId: string, credentialId: string): Promise<{
    type: "mcp_oauth_validation";
    validated: true;
    expires_in: number | null;
  }> {
    return this.client.request("POST", `/v1/vaults/${vaultId}/credentials/${credentialId}/mcp_oauth_validate`);
  }

  async archive(vaultId: string, credentialId: string): Promise<Credential> {
    return this.client.request("POST", `/v1/vaults/${vaultId}/credentials/${credentialId}/archive`);
  }

  async delete(vaultId: string, credentialId: string): Promise<void> {
    await this.client.request("DELETE", `/v1/vaults/${vaultId}/credentials/${credentialId}`);
  }
}
