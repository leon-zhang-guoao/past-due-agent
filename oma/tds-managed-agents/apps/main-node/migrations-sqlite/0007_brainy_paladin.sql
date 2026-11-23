ALTER TABLE `agents` ADD `created_by_type` text;--> statement-breakpoint
ALTER TABLE `agents` ADD `created_by_id` text;--> statement-breakpoint
CREATE INDEX `idx_agents_tenant_creator` ON `agents` (`tenant_id`,`created_by_type`,`created_by_id`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `created_by_type` text;--> statement-breakpoint
ALTER TABLE `sessions` ADD `created_by_id` text;--> statement-breakpoint
CREATE INDEX `idx_sessions_tenant_creator` ON `sessions` (`tenant_id`,`created_by_type`,`created_by_id`);--> statement-breakpoint
ALTER TABLE `memories` ADD `created_by_type` text;--> statement-breakpoint
ALTER TABLE `memories` ADD `created_by_id` text;--> statement-breakpoint
CREATE INDEX `idx_memories_tenant_creator` ON `memories` (`store_id`,`created_by_type`,`created_by_id`);--> statement-breakpoint
ALTER TABLE `memory_stores` ADD `created_by_type` text;--> statement-breakpoint
ALTER TABLE `memory_stores` ADD `created_by_id` text;--> statement-breakpoint
CREATE INDEX `idx_memory_stores_tenant_creator` ON `memory_stores` (`tenant_id`,`created_by_type`,`created_by_id`);--> statement-breakpoint
ALTER TABLE `files` ADD `created_by_type` text;--> statement-breakpoint
ALTER TABLE `files` ADD `created_by_id` text;--> statement-breakpoint
CREATE INDEX `idx_files_tenant_creator` ON `files` (`tenant_id`,`created_by_type`,`created_by_id`);
--> statement-breakpoint
UPDATE `agents` SET `created_by_type` = 'system', `created_by_id` = 'legacy'
  WHERE `created_by_type` IS NULL OR `created_by_id` IS NULL;--> statement-breakpoint
UPDATE `sessions` SET `created_by_type` = 'system', `created_by_id` = 'legacy'
  WHERE `created_by_type` IS NULL OR `created_by_id` IS NULL;--> statement-breakpoint
UPDATE `memory_stores` SET `created_by_type` = 'system', `created_by_id` = 'legacy'
  WHERE `created_by_type` IS NULL OR `created_by_id` IS NULL;--> statement-breakpoint
UPDATE `memories` SET `created_by_type` = 'system', `created_by_id` = 'legacy'
  WHERE `created_by_type` IS NULL OR `created_by_id` IS NULL;--> statement-breakpoint
UPDATE `files` SET `created_by_type` = 'system', `created_by_id` = 'legacy'
  WHERE `created_by_type` IS NULL OR `created_by_id` IS NULL;
