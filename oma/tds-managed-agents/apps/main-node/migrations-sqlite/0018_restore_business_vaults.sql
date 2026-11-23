UPDATE `vaults`
SET `session_attachable` = 1
WHERE `id` IN (
  SELECT value FROM `slack_publications`, json_each(`additional_vault_ids`)
);
