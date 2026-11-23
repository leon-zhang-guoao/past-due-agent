ALTER TABLE `webhook_subscriptions` ADD COLUMN `app_ids_json` text NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE `webhook_subscriptions` ADD COLUMN `agent_ids_json` text NOT NULL DEFAULT '[]';
