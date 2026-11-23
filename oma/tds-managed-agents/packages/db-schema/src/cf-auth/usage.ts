// Usage events (CF SQLite / D1).
//
// Raw resource-usage event log. OSS owns this table; the hosted billing
// worker reads via /v1/internal/usage_events, applies its rate map,
// debits credit_ledger, then POSTs ack to flip billed_at.
//
// Source: apps/main/migrations/_archive/0017_usage_events.sql.

import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const usage_events = sqliteTable(
  "usage_events",
  {
    // INTEGER PRIMARY KEY AUTOINCREMENT.
    id: integer("id").primaryKey({ autoIncrement: true }),
    tenant_id: text("tenant_id").notNull(),
    session_id: text("session_id").notNull(),
    agent_id: text("agent_id"),
    kind: text("kind").notNull(),
    value: integer("value").notNull(),
    created_at: integer("created_at").notNull(),
    billed_at: integer("billed_at"),
  },
  (t) => [
    // Partial: keeps the listUnbilled scan O(unbilled).
    index("idx_usage_events_unbilled")
      .on(t.tenant_id, t.id)
      .where(sql`"billed_at" IS NULL`),
    index("idx_usage_events_session").on(t.session_id),
  ],
);

export const token_usage_events = sqliteTable(
  "token_usage_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    tenant_id: text("tenant_id").notNull(),
    session_id: text("session_id").notNull(),
    api_key_id: text("api_key_id"),
    account_id: text("account_id"),
    app_id: text("app_id"),
    model: text("model"),
    input_tokens: integer("input_tokens").notNull().default(0),
    output_tokens: integer("output_tokens").notNull().default(0),
    cache_read_input_tokens: integer("cache_read_input_tokens").notNull().default(0),
    cache_creation_input_tokens: integer("cache_creation_input_tokens").notNull().default(0),
    created_at: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_token_usage_tenant_time").on(t.tenant_id, t.created_at),
    index("idx_token_usage_api_key_time").on(t.tenant_id, t.api_key_id, t.created_at),
    index("idx_token_usage_account_time").on(t.tenant_id, t.account_id, t.created_at),
    index("idx_token_usage_app_time").on(t.tenant_id, t.app_id, t.created_at),
  ],
);
