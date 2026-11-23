CREATE TABLE `notification_smtp_configs` (
  `id` TEXT PRIMARY KEY NOT NULL,
  `tenant_id` TEXT NOT NULL,
  `name` TEXT NOT NULL,
  `host` TEXT NOT NULL,
  `port` INTEGER NOT NULL,
  `secure` INTEGER NOT NULL,
  `from_address` TEXT NOT NULL,
  `username` TEXT,
  `password_cipher` TEXT,
  `status` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
