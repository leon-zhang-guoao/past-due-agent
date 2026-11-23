import type { CredentialService } from "@open-managed-agents/credentials-store";
import type { VaultService } from "@open-managed-agents/vaults-store";

/** Resolve only deployment-approved origins and active, origin-bound Vault credentials.
 * Read/publication capabilities and principal gates remain with each caller. */
export async function resolvePaperlessCredential(deps: {
  credentials: CredentialService; vaults: VaultService; allowedOrigins: readonly string[];
}, tenantId: string, entry: { url: string; vault_id: string; credential_id: string }): Promise<string | null> {
  if (!deps.allowedOrigins.includes(entry.url)) return null;
  const vaults = await deps.vaults.list({ tenantId, includeArchived: false });
  if (!vaults.some((vault) => vault.id === entry.vault_id)) return null;
  const credential = await deps.credentials.get({ tenantId, vaultId: entry.vault_id, credentialId: entry.credential_id });
  if (!credential || credential.archived_at || credential.auth?.type !== "static_bearer" || !credential.auth.token ||
    credential.auth.mcp_server_url && credential.auth.mcp_server_url !== entry.url) return null;
  return credential.auth.token;
}
