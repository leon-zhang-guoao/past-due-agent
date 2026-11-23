CREATE TABLE "environment_work_items" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"session_id" text NOT NULL,
	"active_key" text,
	"state" text NOT NULL,
	"metadata_json" text NOT NULL,
	"secret" text NOT NULL,
	"lease_owner" text,
	"created_at" bigint NOT NULL,
	"acknowledged_at" bigint,
	"started_at" bigint,
	"latest_heartbeat_at" bigint,
	"lease_expires_at" bigint,
	"stop_requested_at" bigint,
	"stopped_at" bigint
);
--> statement-breakpoint
CREATE TABLE "environment_worker_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"name" text NOT NULL,
	"prefix" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" bigint NOT NULL,
	"revoked_at" bigint
);
--> statement-breakpoint
CREATE TABLE "session_execution_inputs" (
	"session_id" text NOT NULL,
	"event_seq" bigint NOT NULL,
	"event_id" text NOT NULL,
	"work_id" text NOT NULL,
	"worker_id" text NOT NULL,
	"state" text NOT NULL,
	"claimed_at" bigint NOT NULL,
	"completed_at" bigint,
	"error" text,
	CONSTRAINT "session_execution_inputs_session_id_event_seq_pk" PRIMARY KEY("session_id","event_seq")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_environment_work_active_key" ON "environment_work_items" USING btree ("active_key");--> statement-breakpoint
CREATE INDEX "idx_environment_work_poll" ON "environment_work_items" USING btree ("tenant_id","environment_id","state","created_at");--> statement-breakpoint
CREATE INDEX "idx_environment_work_lease" ON "environment_work_items" USING btree ("state","lease_expires_at");--> statement-breakpoint
CREATE INDEX "idx_environment_work_session" ON "environment_work_items" USING btree ("tenant_id","session_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_environment_worker_keys_hash" ON "environment_worker_keys" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "idx_environment_worker_keys_environment" ON "environment_worker_keys" USING btree ("tenant_id","environment_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_session_execution_inputs_work" ON "session_execution_inputs" USING btree ("work_id","state");