ALTER TABLE model_cards ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE model_cards SET model = model_id WHERE model = '';
--> statement-breakpoint
-- Older PostgreSQL schemas require this legacy column on inserts.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'model_cards' AND column_name = 'display_name'
  ) THEN
    ALTER TABLE model_cards ALTER COLUMN display_name SET DEFAULT '';
  END IF;
END;
$$;
--> statement-breakpoint
ALTER TABLE model_cards ADD COLUMN supports_decisions INTEGER NOT NULL DEFAULT 0;
