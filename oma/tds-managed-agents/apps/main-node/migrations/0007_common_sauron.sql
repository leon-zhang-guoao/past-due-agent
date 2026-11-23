ALTER TABLE "agents" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "agents" ADD COLUMN "created_by_id" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "created_by_id" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "created_by_id" text;--> statement-breakpoint
ALTER TABLE "memory_stores" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "memory_stores" ADD COLUMN "created_by_id" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "created_by_type" text;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "created_by_id" text;--> statement-breakpoint
CREATE INDEX "idx_agents_tenant_creator" ON "agents" USING btree ("tenant_id","created_by_type","created_by_id");--> statement-breakpoint
CREATE INDEX "idx_sessions_tenant_creator" ON "sessions" USING btree ("tenant_id","created_by_type","created_by_id");--> statement-breakpoint
CREATE INDEX "idx_memories_tenant_creator" ON "memories" USING btree ("store_id","created_by_type","created_by_id");--> statement-breakpoint
CREATE INDEX "idx_memory_stores_tenant_creator" ON "memory_stores" USING btree ("tenant_id","created_by_type","created_by_id");--> statement-breakpoint
CREATE INDEX "idx_files_tenant_creator" ON "files" USING btree ("tenant_id","created_by_type","created_by_id");
--> statement-breakpoint
UPDATE "agents" SET "created_by_type" = 'system', "created_by_id" = 'legacy'
  WHERE "created_by_type" IS NULL OR "created_by_id" IS NULL;--> statement-breakpoint
UPDATE "sessions" SET "created_by_type" = 'system', "created_by_id" = 'legacy'
  WHERE "created_by_type" IS NULL OR "created_by_id" IS NULL;--> statement-breakpoint
UPDATE "memory_stores" SET "created_by_type" = 'system', "created_by_id" = 'legacy'
  WHERE "created_by_type" IS NULL OR "created_by_id" IS NULL;--> statement-breakpoint
UPDATE "memories" SET "created_by_type" = 'system', "created_by_id" = 'legacy'
  WHERE "created_by_type" IS NULL OR "created_by_id" IS NULL;--> statement-breakpoint
UPDATE "files" SET "created_by_type" = 'system', "created_by_id" = 'legacy'
  WHERE "created_by_type" IS NULL OR "created_by_id" IS NULL;
