ALTER TABLE token_usage_events ADD COLUMN source_event_id TEXT;
CREATE INDEX IF NOT EXISTS idx_token_usage_source_event
  ON token_usage_events (tenant_id, source_event_id);
