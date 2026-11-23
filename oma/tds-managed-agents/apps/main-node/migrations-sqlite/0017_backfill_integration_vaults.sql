UPDATE `vaults`
SET `session_attachable` = 0
WHERE `id` IN (
  SELECT `vault_id` FROM `linear_installations` WHERE `vault_id` IS NOT NULL
  UNION SELECT `vault_id` FROM `linear_publications` WHERE `vault_id` IS NOT NULL
  UNION SELECT `vault_id` FROM `github_installations` WHERE `vault_id` IS NOT NULL
  UNION SELECT `vault_id` FROM `github_publications` WHERE `vault_id` IS NOT NULL
  UNION SELECT `vault_id` FROM `slack_installations` WHERE `vault_id` IS NOT NULL
  UNION SELECT `bot_vault_id` FROM `slack_installations` WHERE `bot_vault_id` IS NOT NULL
  UNION SELECT value FROM `slack_publications`, json_each(`additional_vault_ids`)
);
