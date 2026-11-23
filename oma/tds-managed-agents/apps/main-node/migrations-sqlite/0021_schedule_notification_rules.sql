CREATE TABLE `agent_schedule_notification_rules` (
  `schedule_id` TEXT PRIMARY KEY NOT NULL,
  `tenant_id` TEXT NOT NULL,
  `on_outcome` TEXT NOT NULL,
  `smtp_config_id` TEXT,
  `email_recipients_json` TEXT NOT NULL,
  `endpoint_ids_json` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
