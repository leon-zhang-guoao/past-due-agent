import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const environment_work_items = sqliteTable(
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
    lease_epoch: integer("lease_epoch").notNull().default(0),
    created_at: integer("created_at").notNull(),
    acknowledged_at: integer("acknowledged_at"),
    started_at: integer("started_at"),
    latest_heartbeat_at: integer("latest_heartbeat_at"),
    lease_expires_at: integer("lease_expires_at"),
    stop_requested_at: integer("stop_requested_at"),
    stopped_at: integer("stopped_at"),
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

export const environment_worker_keys = sqliteTable(
  "environment_worker_keys",
  {
    id: text("id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    environment_id: text("environment_id").notNull(),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    hash: text("hash").notNull(),
    created_at: integer("created_at").notNull(),
    revoked_at: integer("revoked_at"),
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

export const session_execution_inputs = sqliteTable(
  "session_execution_inputs",
  {
    session_id: text("session_id").notNull(),
    event_seq: integer("event_seq").notNull(),
    event_id: text("event_id").notNull(),
    work_id: text("work_id").notNull(),
    worker_id: text("worker_id").notNull(),
    lease_epoch: integer("lease_epoch").notNull().default(0),
    state: text("state").notNull(),
    claimed_at: integer("claimed_at").notNull(),
    completed_at: integer("completed_at"),
    error: text("error"),
  },
  (t) => [
    primaryKey({ columns: [t.session_id, t.event_seq] }),
    index("idx_session_execution_inputs_work").on(t.work_id, t.state),
  ],
);

export const managed_sandbox_leases = sqliteTable(
  "managed_sandbox_leases",
  {
    session_id: text("session_id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    environment_id: text("environment_id").notNull(),
    provider: text("provider").notNull(),
    sandbox_id: text("sandbox_id").notNull(),
    generation: integer("generation").notNull(),
    handle_metadata_json: text("handle_metadata_json").notNull(),
    checkpoint_json: text("checkpoint_json"),
    owner_token: text("owner_token"),
    revision: integer("revision").notNull(),
    updated_at: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_managed_sandbox_environment").on(
      t.tenant_id,
      t.environment_id,
      t.updated_at,
    ),
  ],
);
