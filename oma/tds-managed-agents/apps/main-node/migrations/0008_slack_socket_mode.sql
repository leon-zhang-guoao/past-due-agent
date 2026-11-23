ALTER TABLE "slack_publications" ADD COLUMN "connection_mode" text NOT NULL DEFAULT 'webhook';
ALTER TABLE "slack_publications" ADD COLUMN "app_token_cipher" text;
