CREATE TABLE "managed_sandbox_leases" (
	"session_id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"provider" text NOT NULL,
	"sandbox_id" text NOT NULL,
	"generation" bigint NOT NULL,
	"handle_metadata_json" text NOT NULL,
	"checkpoint_json" text,
	"owner_token" text,
	"revision" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_managed_sandbox_environment" ON "managed_sandbox_leases" USING btree ("tenant_id","environment_id","updated_at");