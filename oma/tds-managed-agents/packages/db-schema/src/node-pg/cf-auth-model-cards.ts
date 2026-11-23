// Model Cards on Node PostgreSQL.

import { sql } from "drizzle-orm";
import { bigint, index, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";

export const model_cards = pgTable(
  "model_cards",
  {
    id: text("id").primaryKey().notNull(),
    tenant_id: text("tenant_id").notNull(),
    model_id: text("model_id").notNull(),
    model: text("model").notNull().default(""),
    provider: text("provider").notNull(),
    // Retain existing PostgreSQL labels for compatibility.
    display_name: text("display_name").notNull().default(""),
    base_url: text("base_url"),
    decisions_url: text("decisions_url"),
    supports_decisions: integer("supports_decisions").notNull().default(0),
    custom_headers: text("custom_headers"),
    api_key_cipher: text("api_key_cipher").notNull(),
    api_key_preview: text("api_key_preview").notNull(),
    // Integer flag (NOT boolean) to mirror CF / source SQL.
    is_default: bigint("is_default", { mode: "number" }).notNull().default(0),
    created_at: bigint("created_at", { mode: "number" }).notNull(),
    updated_at: bigint("updated_at", { mode: "number" }),
    archived_at: bigint("archived_at", { mode: "number" }),
  },
  (t) => [
    uniqueIndex("idx_model_cards_model_id").on(t.tenant_id, t.model_id),
    uniqueIndex("idx_model_cards_default").on(t.tenant_id).where(sql`"is_default" = 1`),
    index("idx_model_cards_tenant").on(t.tenant_id, t.created_at),
  ],
);
