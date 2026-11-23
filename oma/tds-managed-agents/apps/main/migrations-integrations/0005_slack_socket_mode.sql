-- Slack Socket Mode credentials and per-publication transport selection.
-- Existing publications remain on the HTTP webhook transport.
ALTER TABLE "slack_publications" ADD COLUMN "connection_mode" TEXT NOT NULL DEFAULT 'webhook';
ALTER TABLE "slack_publications" ADD COLUMN "app_token_cipher" TEXT;
