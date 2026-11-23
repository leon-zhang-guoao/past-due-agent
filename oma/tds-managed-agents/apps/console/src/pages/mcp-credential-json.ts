export type HeaderInput = { name: string; value: string; expires_at: string; sensitive: boolean };

export type ParsedMcpCredential = {
  displayName: string;
  url: string;
  headers: HeaderInput[];
};

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const RESERVED_HEADERS = new Set([
  "authorization", "content-length", "connection", "host", "keep-alive",
  "proxy-authenticate", "proxy-authorization", "te", "trailer",
  "transfer-encoding", "upgrade",
]);

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function headerRows(value: unknown, sensitive: boolean): HeaderInput[] {
  if (!Array.isArray(value)) throw new Error("headers must be an array or a name/value object.");
  return value.map((entry, index) => {
    const row = record(entry);
    if (!row || typeof row.name !== "string" || typeof row.value !== "string") {
      throw new Error(`Header ${index + 1} needs string name and value fields.`);
    }
    if (row.expires_at !== undefined && typeof row.expires_at !== "string") {
      throw new Error(`Header ${index + 1} has an invalid expires_at value.`);
    }
    return {
      name: row.name,
      value: row.value,
      expires_at: typeof row.expires_at === "string" ? row.expires_at : "",
      sensitive: typeof row.sensitive === "boolean" ? row.sensitive : sensitive,
    };
  });
}

/** Accept OMA credential JSON and the common Cursor mcpServers JSON shape. */
export function parseMcpCredentialJson(
  text: string,
  options: { currentUrl?: string; currentName?: string; existingSecretNames?: string[] } = {},
): ParsedMcpCredential {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Enter valid JSON."); }
  let source = record(parsed);
  if (!source) throw new Error("Credential JSON must be an object.");

  let cursorName = "";
  const servers = record(source.mcpServers);
  if (servers) {
    const entries = Object.entries(servers);
    if (entries.length !== 1) throw new Error("Paste one MCP server at a time from mcpServers.");
    cursorName = entries[0][0];
    source = record(entries[0][1]);
    if (!source) throw new Error("The MCP server entry must be an object.");
  }

  const auth = record(source.auth) ?? source;
  if (auth.type !== undefined && auth.type !== "static_headers") {
    throw new Error("This JSON editor accepts custom-header credentials only.");
  }
  const url = auth.mcp_server_url ?? source.url ?? options.currentUrl;
  if (typeof url !== "string" || !url.trim()) throw new Error("MCP server URL is required.");
  if (options.currentUrl && url !== options.currentUrl) {
    throw new Error("The MCP server URL of an existing credential cannot be changed.");
  }
  const name = source.display_name ?? source.name ?? (cursorName || options.currentName || "Custom MCP");
  if (typeof name !== "string" || !name.trim()) throw new Error("Display name must be a nonempty string.");

  let headers: HeaderInput[];
  const rawHeaders = auth.headers;
  if (Array.isArray(rawHeaders)) {
    headers = headerRows(rawHeaders, true);
  } else {
    const headerObject = record(rawHeaders);
    if (!headerObject) throw new Error("Provide headers as an array or a name/value object.");
    headers = Object.entries(headerObject).map(([headerName, value]) => {
      if (typeof value !== "string") throw new Error(`Header ${headerName} must have a string value.`);
      return { name: headerName, value, expires_at: "", sensitive: true };
    });
  }
  if (auth.public_headers !== undefined) headers.push(...headerRows(auth.public_headers, false));
  if (headers.length === 0) throw new Error("Add at least one header.");
  if (headers.length > 16) throw new Error("A credential supports at most 16 headers.");
  const existingSecrets = new Set((options.existingSecretNames ?? []).map((item) => item.toLowerCase()));
  const seen = new Set<string>();
  for (const header of headers) {
    const key = header.name.trim().toLowerCase();
    if (!key || seen.has(key)) throw new Error(`Header names must be nonempty and unique: ${header.name}`);
    if (!HEADER_NAME.test(header.name) || key.startsWith("proxy-")) {
      throw new Error(`Invalid header name: ${header.name}`);
    }
    if (RESERVED_HEADERS.has(key)) {
      throw new Error(key === "authorization"
        ? "Authorization cannot be used as a custom header; choose Bearer token instead."
        : `Header ${header.name} is reserved.`);
    }
    seen.add(key);
    if (!header.value && !(header.sensitive && existingSecrets.has(key))) {
      throw new Error(`Header ${header.name} needs a value.`);
    }
    if (header.value.length > 8192 || /[\r\n]/.test(header.value)) {
      throw new Error(`Header ${header.name} has an invalid value.`);
    }
    if (header.expires_at && Number.isNaN(Date.parse(header.expires_at))) {
      throw new Error(`Header ${header.name} has an invalid expires_at value.`);
    }
  }
  return { displayName: name.trim(), url: url.trim(), headers };
}

export function staticHeadersJsonTemplate(input: ParsedMcpCredential): string {
  return JSON.stringify({
    display_name: input.displayName,
    auth: {
      type: "static_headers",
      mcp_server_url: input.url,
      headers: input.headers.filter((header) => header.sensitive).map(({ name, value, expires_at }) => ({
        name, value, ...(expires_at ? { expires_at } : {}),
      })),
      public_headers: input.headers.filter((header) => !header.sensitive).map(({ name, value, expires_at }) => ({
        name, value, ...(expires_at ? { expires_at } : {}),
      })),
    },
  }, null, 2);
}
