import type { SqlClient } from "@open-managed-agents/sql-client";

export interface TokenUsageInput {
  tenantId: string; sessionId: string; apiKeyId?: string | null; accountId?: string | null;
  appId?: string | null; model?: string | null; inputTokens: number; outputTokens: number;
  cacheReadInputTokens?: number; cacheCreationInputTokens?: number; sourceEventId?: string | null;
  createdAt?: number;
}

export class NodeTokenUsageStore {
  constructor(private readonly client: SqlClient, private readonly dialect: "sqlite" | "postgres" = "sqlite") {}

  async recordTokenUsage(e: TokenUsageInput): Promise<void> {
    const values = [e.inputTokens, e.outputTokens, e.cacheReadInputTokens, e.cacheCreationInputTokens]
      .map((value) => Math.max(0, Math.floor(Number(value) || 0)));
    if (values.every((value) => value === 0)) return;
    if (e.sourceEventId) {
      const existing = await this.client.prepare(
        `SELECT 1 AS one FROM token_usage_events WHERE tenant_id = ? AND source_event_id = ? LIMIT 1`,
      ).bind(e.tenantId, e.sourceEventId).first<{ one: number }>();
      if (existing) return;
    }
    await this.client.prepare(`
      INSERT INTO token_usage_events
        (tenant_id, session_id, api_key_id, account_id, app_id, model, input_tokens, output_tokens,
         cache_read_input_tokens, cache_creation_input_tokens, source_event_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      e.tenantId, e.sessionId, e.apiKeyId ?? null, e.accountId ?? null, e.appId ?? null, e.model ?? null,
      values[0], values[1], values[2], values[3], e.sourceEventId ?? null, e.createdAt ?? Date.now(),
    ).run();
  }

  async reportTokenUsage(opts: {
    tenantId: string; startingAt: number; endingAt: number; bucketWidth: "1d" | "1h" | "1m";
    apiKeyIds?: string[]; accountIds?: string[]; appIds?: string[]; groupBy?: string[];
  }): Promise<Array<Record<string, unknown>>> {
    const bucket = this.dialect === "postgres"
      ? opts.bucketWidth === "1h"
        ? `to_char(to_timestamp(created_at / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:00:00"Z"')`
        : opts.bucketWidth === "1m"
          ? `to_char(to_timestamp(created_at / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:00"Z"')`
          : `to_char(to_timestamp(created_at / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"00:00:00"Z"')`
      : opts.bucketWidth === "1h"
        ? "strftime('%Y-%m-%dT%H:00:00Z', created_at / 1000, 'unixepoch')"
        : opts.bucketWidth === "1m"
          ? "strftime('%Y-%m-%dT%H:%M:00Z', created_at / 1000, 'unixepoch')"
          : "strftime('%Y-%m-%dT00:00:00Z', created_at / 1000, 'unixepoch')";
    const dimensions = Array.from(new Set(opts.groupBy ?? [])).filter((x) =>
      ["api_key_id", "account_id", "workspace_id", "model", "app_id"].includes(x));
    const select = [
      `${bucket} AS starting_at`,
      ...dimensions.map((x) => x === "workspace_id" ? "tenant_id AS workspace_id" : x),
      "COUNT(*) AS requests", "SUM(input_tokens) AS input_tokens", "SUM(output_tokens) AS output_tokens",
      "SUM(cache_read_input_tokens) AS cache_read_input_tokens",
      "SUM(cache_creation_input_tokens) AS cache_creation_input_tokens",
    ];
    const args: unknown[] = [opts.tenantId, opts.startingAt, opts.endingAt];
    const where = ["tenant_id = ?", "created_at >= ?", "created_at < ?"];
    for (const [field, values] of [["api_key_id", opts.apiKeyIds], ["account_id", opts.accountIds]] as const) {
      if (values?.length) { where.push(`${field} IN (${values.map(() => "?").join(",")})`); args.push(...values); }
    }
    if (opts.appIds?.length) { where.push(`app_id IN (${opts.appIds.map(() => "?").join(",")})`); args.push(...opts.appIds); }
    const result = await this.client.prepare(`
      SELECT ${select.join(", ")} FROM token_usage_events WHERE ${where.join(" AND ")}
      GROUP BY ${["starting_at", ...dimensions].join(", ")}
      ORDER BY ${["starting_at", ...dimensions].join(", ")} ASC
    `).bind(...args).all<Record<string, unknown> & { starting_at: string }>();
    const span = opts.bucketWidth === "1h" ? 3600000 : opts.bucketWidth === "1m" ? 60000 : 86400000;
    return (result.results ?? []).map((row) => ({ ...row, ending_at: new Date(new Date(row.starting_at).getTime() + span).toISOString() }));
  }
}
