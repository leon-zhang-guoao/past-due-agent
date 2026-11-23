-- Durable per-model-call token ledger.  Unlike session state, this is an
-- append-only audit surface and can be aggregated by API key, account, or
-- workspace without reading a Durable Object.
CREATE TABLE IF NOT EXISTS token_usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  api_key_id TEXT,
  account_id TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_token_usage_tenant_time
  ON token_usage_events (tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_token_usage_api_key_time
  ON token_usage_events (tenant_id, api_key_id, created_at);
CREATE INDEX IF NOT EXISTS idx_token_usage_account_time
  ON token_usage_events (tenant_id, account_id, created_at);
