CREATE TABLE "apps" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "name" text NOT NULL,
  "external_id" text NOT NULL,
  "description" text,
  "owner" text,
  "category" text,
  "tags" text NOT NULL DEFAULT '[]',
  "metadata" text NOT NULL DEFAULT '{}',
  "created_at" bigint NOT NULL,
  "updated_at" bigint NOT NULL,
  "archived_at" bigint
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_apps_tenant_external" ON "apps" USING btree ("tenant_id","external_id");
--> statement-breakpoint
CREATE INDEX "idx_apps_tenant_updated" ON "apps" USING btree ("tenant_id","updated_at");
--> statement-breakpoint
CREATE TABLE "app_sessions" (
  "tenant_id" text NOT NULL,
  "app_id" text NOT NULL,
  "session_id" text NOT NULL,
  "created_at" bigint NOT NULL,
  PRIMARY KEY ("tenant_id","session_id")
);
--> statement-breakpoint
CREATE INDEX "idx_app_sessions_app_created" ON "app_sessions" USING btree ("tenant_id","app_id","created_at");
