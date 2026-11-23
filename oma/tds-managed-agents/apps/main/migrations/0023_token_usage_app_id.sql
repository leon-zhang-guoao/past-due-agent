ALTER TABLE token_usage_events ADD COLUMN app_id TEXT;
CREATE INDEX IF NOT EXISTS idx_token_usage_app_time
  ON token_usage_events (tenant_id, app_id, created_at);
