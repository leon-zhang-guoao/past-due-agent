CREATE TABLE `agent_schedules` (
  `id` TEXT PRIMARY KEY NOT NULL,
  `tenant_id` TEXT NOT NULL,
  `name` TEXT NOT NULL,
  `agent_id` TEXT NOT NULL,
  `agent_version` INTEGER NOT NULL,
  `environment_id` TEXT NOT NULL,
  `initial_message` TEXT NOT NULL,
  `cron_expression` TEXT NOT NULL,
  `timezone` TEXT NOT NULL,
  `status` TEXT NOT NULL,
  `next_run_at` INTEGER,
  `last_run_at` INTEGER,
  `lease_owner` TEXT,
  `lease_until` INTEGER,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL,
  `archived_at` INTEGER
);
