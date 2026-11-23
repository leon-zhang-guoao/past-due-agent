CREATE TABLE `agent_schedule_notification_deliveries` (
  `id` TEXT PRIMARY KEY NOT NULL,
  `schedule_id` TEXT NOT NULL,
  `session_id` TEXT NOT NULL,
  `destination_id` TEXT NOT NULL,
  `destination_type` TEXT NOT NULL,
  `state` TEXT NOT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `last_error` TEXT,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL,
  UNIQUE (`session_id`, `destination_id`)
);
