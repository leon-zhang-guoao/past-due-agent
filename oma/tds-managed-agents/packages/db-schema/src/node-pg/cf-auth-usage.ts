// Usage events (Node-PG variant of cf-auth/usage).
//
// On PG, INTEGER PRIMARY KEY AUTOINCREMENT becomes BIGSERIAL.

import { sql } from "drizzle-orm";
import { bigint, bigserial, index, pgTable, text } from "drizzle-orm/pg-core";

export const usage_events = pgTable(
  "usage_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    session_id: text("session_id").notNull(),
    agent_id: text("agent_id"),
    kind: text("kind").notNull(),
    value: bigint("value", { mode: "number" }).notNull(),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    billed_at: bigint("billed_at", { mode: "number" }),
  },
  (t) => [
    index("idx_usage_events_unbilled")
      .on(t.tenant_id, t.id)
      .where(sql`"billed_at" IS NULL`),
    index("idx_usage_events_session").on(t.session_id),
  ],
);

export const token_usage_events = pgTable("token_usage_events", {
  id: bigserial("id", { mode: "number" }).primaryKey().notNull(),
  tenant_id: text("tenant_id").notNull(),
  session_id: text("session_id").notNull(),
  api_key_id: text("api_key_id"),
  account_id: text("account_id"),
  app_id: text("app_id"),
  model: text("model"),
  input_tokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
  output_tokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
  cache_read_input_tokens: bigint("cache_read_input_tokens", { mode: "number" }).notNull().default(0),
  cache_creation_input_tokens: bigint("cache_creation_input_tokens", { mode: "number" }).notNull().default(0),
  created_at: bigint("created_at", { mode: "number" }).notNull(),
}, (t) => [
  index("idx_token_usage_tenant_time").on(t.tenant_id, t.created_at),
  index("idx_token_usage_api_key_time").on(t.tenant_id, t.api_key_id, t.created_at),
  index("idx_token_usage_account_time").on(t.tenant_id, t.account_id, t.created_at),
  index("idx_token_usage_app_time").on(t.tenant_id, t.app_id, t.created_at),
]);
