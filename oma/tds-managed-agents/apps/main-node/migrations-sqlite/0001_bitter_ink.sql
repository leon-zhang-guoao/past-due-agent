CREATE TABLE `environment_work_items` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`session_id` text NOT NULL,
	`active_key` text,
	`state` text NOT NULL,
	`metadata_json` text NOT NULL,
	`secret` text NOT NULL,
	`lease_owner` text,
	`created_at` integer NOT NULL,
	`acknowledged_at` integer,
	`started_at` integer,
	`latest_heartbeat_at` integer,
	`lease_expires_at` integer,
	`stop_requested_at` integer,
	`stopped_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_environment_work_active_key` ON `environment_work_items` (`active_key`);--> statement-breakpoint
CREATE INDEX `idx_environment_work_poll` ON `environment_work_items` (`tenant_id`,`environment_id`,`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_environment_work_lease` ON `environment_work_items` (`state`,`lease_expires_at`);--> statement-breakpoint
CREATE INDEX `idx_environment_work_session` ON `environment_work_items` (`tenant_id`,`session_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `environment_worker_keys` (
	`id` text PRIMARY KEY NOT NULL,
	`tenant_id` text NOT NULL,
	`environment_id` text NOT NULL,
	`name` text NOT NULL,
	`prefix` text NOT NULL,
	`hash` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_environment_worker_keys_hash` ON `environment_worker_keys` (`hash`);--> statement-breakpoint
CREATE INDEX `idx_environment_worker_keys_environment` ON `environment_worker_keys` (`tenant_id`,`environment_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `session_execution_inputs` (
	`session_id` text NOT NULL,
	`event_seq` integer NOT NULL,
	`event_id` text NOT NULL,
	`work_id` text NOT NULL,
	`worker_id` text NOT NULL,
	`state` text NOT NULL,
	`claimed_at` integer NOT NULL,
	`completed_at` integer,
	`error` text,
	PRIMARY KEY(`session_id`, `event_seq`)
);
--> statement-breakpoint
CREATE INDEX `idx_session_execution_inputs_work` ON `session_execution_inputs` (`work_id`,`state`);