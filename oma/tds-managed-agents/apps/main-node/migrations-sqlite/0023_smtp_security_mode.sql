ALTER TABLE `notification_smtp_configs` ADD COLUMN `security` TEXT NOT NULL DEFAULT 'starttls';
--> statement-breakpoint
UPDATE `notification_smtp_configs`
   SET `security` = CASE WHEN `secure` = 1 THEN 'tls' ELSE 'starttls' END
 WHERE `security` = 'starttls';
