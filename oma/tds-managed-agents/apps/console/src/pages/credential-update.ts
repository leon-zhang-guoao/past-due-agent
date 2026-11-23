export type CredentialUpdateAuthType = "static_bearer" | "static_headers" | "mcp_oauth" | "cap_cli";

export interface StaticHeaderUpdateValue {
  name: string;
  value: string;
  expires_at?: string;
  /** Omitted is secret for backwards compatibility with existing callers. */
  sensitive?: boolean;
}

export interface CredentialUpdateValues {
  displayName: string;
  token?: string;
  accessToken?: string;
  refreshToken?: string;
  clientSecret?: string;
  headers?: StaticHeaderUpdateValue[];
}

/**
 * Build a partial credential update without re-sending stored secrets.
 * Empty secret inputs mean "keep the existing value" rather than erase it.
 */
export function buildCredentialUpdatePayload(
  authType: CredentialUpdateAuthType,
  values: CredentialUpdateValues,
) {
  const auth: Record<string, unknown> = {};

  if ((authType === "static_bearer" || authType === "cap_cli") && values.token?.trim()) {
    auth.token = values.token.trim();
  }
  if (authType === "mcp_oauth") {
    if (values.accessToken?.trim()) auth.access_token = values.accessToken.trim();
    if (values.refreshToken?.trim()) auth.refresh_token = values.refreshToken.trim();
    if (values.clientSecret?.trim()) auth.client_secret = values.clientSecret.trim();
  }
  if (authType === "static_headers" && values.headers) {
    auth.headers = values.headers.filter((header) => header.sensitive !== false).map((header) => ({
      name: header.name.trim(),
      value: header.value,
      ...(header.expires_at?.trim() ? { expires_at: header.expires_at.trim() } : {}),
    }));
    auth.public_headers = values.headers.filter((header) => header.sensitive === false).map((header) => ({
      name: header.name.trim(),
      value: header.value,
      ...(header.expires_at?.trim() ? { expires_at: header.expires_at.trim() } : {}),
    }));
  }

  return {
    display_name: values.displayName.trim(),
    ...(Object.keys(auth).length > 0 ? { auth } : {}),
  };
}
