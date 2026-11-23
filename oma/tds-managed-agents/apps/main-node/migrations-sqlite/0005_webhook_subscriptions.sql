CREATE TABLE `webhook_subscriptions` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL,
  `url` text NOT NULL,
  `event_types_json` text NOT NULL,
  `enabled` integer NOT NULL DEFAULT 1,
  `signing_secret_cipher` text NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL,
  `deleted_at` integer
);
--> statement-breakpoint
CREATE INDEX `webhook_subscriptions_tenant_idx` ON `webhook_subscriptions` (`tenant_id`);
--> statement-breakpoint
CREATE TABLE `webhook_events` (
  `id` text PRIMARY KEY NOT NULL,
  `tenant_id` text NOT NULL,
  `session_id` text NOT NULL,
  `session_event_seq` integer NOT NULL,
  `event_type` text NOT NULL,
  `payload_json` text NOT NULL,
  `created_at` integer NOT NULL,
  CONSTRAINT `webhook_events_session_event_unique` UNIQUE(`tenant_id`, `session_id`, `session_event_seq`)
);
--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
  `id` text PRIMARY KEY NOT NULL,
  `webhook_event_id` text NOT NULL,
  `subscription_id` text NOT NULL,
  `url_snapshot` text NOT NULL,
  `signing_secret_cipher_snapshot` text NOT NULL,
  `status` text NOT NULL,
  `attempt_count` integer NOT NULL DEFAULT 0,
  `next_attempt_at` integer NOT NULL,
  `last_error` text,
  `delivered_at` integer,
  `created_at` integer NOT NULL,
  CONSTRAINT `webhook_deliveries_subscription_event_unique` UNIQUE(`subscription_id`, `webhook_event_id`)
);
--> statement-breakpoint
CREATE INDEX `webhook_deliveries_due_idx` ON `webhook_deliveries` (`status`, `next_attempt_at`);
