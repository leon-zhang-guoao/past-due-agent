CREATE TABLE `agent_schedule_runs` (
  `id` TEXT PRIMARY KEY NOT NULL,
  `tenant_id` TEXT NOT NULL,
  `schedule_id` TEXT NOT NULL,
  `session_id` TEXT NOT NULL UNIQUE,
  `trigger` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `notifications_enqueued_at` INTEGER
);
--> statement-breakpoint
CREATE INDEX `idx_agent_schedule_runs_notifications`
  ON `agent_schedule_runs` (`notifications_enqueued_at`, `created_at`);
