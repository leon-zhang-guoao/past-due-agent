CREATE TABLE `notification_endpoints` (
  `id` TEXT PRIMARY KEY NOT NULL,
  `tenant_id` TEXT NOT NULL,
  `name` TEXT NOT NULL,
  `channel` TEXT NOT NULL,
  `url_cipher` TEXT NOT NULL,
  `status` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
