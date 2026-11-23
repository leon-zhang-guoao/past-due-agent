import {
  bigint,
  index,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const environment_work_items = pgTable(
  "environment_work_items",
  {
    id: text("id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    environment_id: text("environment_id").notNull(),
    session_id: text("session_id").notNull(),
    active_key: text("active_key"),
    state: text("state").notNull(),
    metadata_json: text("metadata_json").notNull(),
    secret: text("secret").notNull(),
    lease_owner: text("lease_owner"),
    lease_epoch: bigint("lease_epoch", { mode: "number" }).notNull().default(0),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    acknowledged_at: bigint("acknowledged_at", { mode: "number" }),
    started_at: bigint("started_at", { mode: "number" }),
    latest_heartbeat_at: bigint("latest_heartbeat_at", { mode: "number" }),
    lease_expires_at: bigint("lease_expires_at", { mode: "number" }),
    stop_requested_at: bigint("stop_requested_at", { mode: "number" }),
    stopped_at: bigint("stopped_at", { mode: "number" }),
  },
  (t) => [
    uniqueIndex("idx_environment_work_active_key").on(t.active_key),
    index("idx_environment_work_poll").on(
      t.tenant_id,
      t.environment_id,
      t.state,
      t.created_at,
    ),
    index("idx_environment_work_lease").on(t.state, t.lease_expires_at),
    index("idx_environment_work_session").on(
      t.tenant_id,
      t.session_id,
      t.created_at,
    ),
  ],
);

export const environment_worker_keys = pgTable(
  "environment_worker_keys",
  {
    id: text("id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    environment_id: text("environment_id").notNull(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull(),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    revoked_at: bigint("revoked_at", { mode: "number" }),
  },
  (t) => [
    uniqueIndex("idx_environment_worker_keys_hash").on(t.hash),
    index("idx_environment_worker_keys_environment").on(
      t.tenant_id,
      t.environment_id,
      t.created_at,
    ),
  ],
);

export const session_execution_inputs = pgTable(
  "session_execution_inputs",
  {
    session_id: text("session_id").notNull(),
    event_seq: bigint("event_seq", { mode: "number" }).notNull(),
    event_id: text("event_id").notNull(),
    work_id: text("work_id").notNull(),
    worker_id: text("worker_id").notNull(),
    lease_epoch: bigint("lease_epoch", { mode: "number" }).notNull().default(0),
    state: text("state").notNull(),
    claimed_at: bigint("claimed_at", { mode: "number" }).notNull(),
    completed_at: bigint("completed_at", { mode: "number" }),
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.session_id, t.event_seq] }),
    index("idx_session_execution_inputs_work").on(t.work_id, t.state),
  ],
);

export const managed_sandbox_leases = pgTable(
  "managed_sandbox_leases",
  {
    session_id: text("session_id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    environment_id: text("environment_id").notNull(),
    provider: text("provider").notNull(),
    sandbox_id: text("sandbox_id").notNull(),
    generation: bigint("generation", { mode: "number" }).notNull(),
    handle_metadata_json: text("handle_metadata_json").notNull(),
    checkpoint_json: text("checkpoint_json"),
    owner_token: text("owner_token"),
    revision: bigint("revision", { mode: "number" }).notNull(),
    updated_at: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (t) => [
    index("idx_managed_sandbox_environment").on(
      t.tenant_id,
      t.environment_id,
      t.updated_at,
    ),
  ],
);
