UPDATE "vaults"
SET "session_attachable" = true
WHERE "id" IN (
  SELECT jsonb_array_elements_text("additional_vault_ids"::jsonb) FROM "slack_publications"
);
