import { Hono } from "hono";
import type { Env } from "@open-managed-agents/shared";
import type { Services } from "@open-managed-agents/services";
import { resolveModelTokenPrice } from "@open-managed-agents/shared";

const app = new Hono<{ Bindings: Env; Variables: { tenant_id: string; services: Services; tenantDb: D1Database } }>();

function timestamp(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : fallback;
}

function list(value: string | undefined): string[] | undefined {
  const out = value?.split(",").map((x) => x.trim()).filter(Boolean);
  return out?.length ? out : undefined;
}

function groups(value: string | undefined): Array<"api_key_id" | "account_id" | "workspace_id" | "model" | "app_id"> {
  const allowed = new Set(["api_key_id", "account_id", "workspace_id", "model", "app_id"]);
  return Array.from(new Set((value ?? "").split(",").filter((x): x is "api_key_id" | "account_id" | "workspace_id" | "model" | "app_id" => allowed.has(x))));
}

async function withDisplayNames(c: { var: { tenantDb: D1Database; tenant_id: string } }, rows: Array<Record<string, unknown>>) {
  const appIds = rows.map((row) => row.app_id).filter((id): id is string => typeof id === "string");
  const accountIds = rows.map((row) => row.account_id).filter((id): id is string => typeof id === "string");
  const [apps, users, workspace] = await Promise.all([
    appIds.length ? c.var.tenantDb.prepare(`SELECT id, name FROM apps WHERE tenant_id = ? AND id IN (${appIds.map(() => "?").join(",")})`).bind(c.var.tenant_id, ...appIds).all<{ id: string; name: string }>().catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
    accountIds.length ? c.var.tenantDb.prepare(`SELECT id, name, email FROM "user" WHERE id IN (${accountIds.map(() => "?").join(",")})`).bind(...accountIds).all<{ id: string; name: string; email: string }>().catch(() => ({ results: [] })) : Promise.resolve({ results: [] }),
    c.var.tenantDb.prepare(`SELECT name FROM tenant WHERE id = ? LIMIT 1`).bind(c.var.tenant_id).first<{ name: string }>().catch(() => null),
  ]);
  const appNames = new Map((apps.results ?? []).map((row) => [row.id, row.name]));
  const userNames = new Map((users.results ?? []).map((row) => [row.id, row.name || row.email]));
  return rows.map((row) => ({
    ...row,
    app_name: typeof row.app_id === "string" ? appNames.get(row.app_id) ?? null : null,
    account_name: typeof row.account_id === "string" ? userNames.get(row.account_id) ?? null : null,
    workspace_name: workspace?.name ?? null,
  }));
}

app.get("/usage_report", async (c) => {
  const now = Date.now();
  const startingAt = timestamp(c.req.query("starting_at"), now - 30 * 86400000);
  const endingAt = timestamp(c.req.query("ending_at"), now);
  if (endingAt <= startingAt) return c.json({ error: "ending_at must be after starting_at" }, 400);
  const width = c.req.query("bucket_width");
  const bucketWidth = width === "1h" || width === "1m" || width === "1d" ? width : "1d";
  const data = await c.var.services.usage.reportTokenUsage({
    tenantId: c.var.tenant_id,
    startingAt,
    endingAt,
    bucketWidth,
    apiKeyIds: list(c.req.query("api_key_ids")),
    accountIds: list(c.req.query("account_ids")),
    appIds: list(c.req.query("app_ids")),
    groupBy: groups(c.req.query("group_by")),
  });
  return c.json({ data: await withDisplayNames(c, data as unknown as Array<Record<string, unknown>>), data_refreshed_at: new Date().toISOString(), has_more: false, next_page: null });
});

app.get("/cost_report", async (c) => {
  const now = Date.now();
  const startingAt = timestamp(c.req.query("starting_at"), now - 30 * 86400000);
  const endingAt = timestamp(c.req.query("ending_at"), now);
  if (endingAt <= startingAt) return c.json({ error: "ending_at must be after starting_at" }, 400);
  const width = c.req.query("bucket_width");
  const bucketWidth = width === "1h" || width === "1m" || width === "1d" ? width : "1d";
  const requestedGroups = groups(c.req.query("group_by"));
  const usage = await c.var.services.usage.reportTokenUsage({
    tenantId: c.var.tenant_id, startingAt, endingAt, bucketWidth,
    apiKeyIds: list(c.req.query("api_key_ids")), accountIds: list(c.req.query("account_ids")), appIds: list(c.req.query("app_ids")),
    groupBy: requestedGroups.includes("model") ? requestedGroups : [...requestedGroups, "model"],
  });
  const data = usage.map((row) => {
    const price = resolveModelTokenPrice(row.model);
    const cached = Math.min(row.input_tokens, row.cache_read_input_tokens);
    const tokenCost = price
      ? ((row.input_tokens - cached) * price.input + cached * (price.cachedInput ?? price.input) + row.output_tokens * price.output) / 1_000_000
      : 0;
    return { ...row, currency: "USD", token_cost: tokenCost, cost: tokenCost, list_cost: tokenCost };
  });
  return c.json({ data: await withDisplayNames(c, data as unknown as Array<Record<string, unknown>>), data_refreshed_at: new Date().toISOString(), has_more: false, next_page: null });
});

app.get("/user_usage_report", async (c) => {
  const url = new URL(c.req.url);
  url.searchParams.set("group_by", "account_id");
  url.pathname = url.pathname.replace(/user_usage_report$/, "usage_report");
  const response = await app.fetch(new Request(url, { method: "GET", headers: c.req.raw.headers }));
  return response;
});

app.get("/user_cost_report", async (c) => {
  const url = new URL(c.req.url);
  url.searchParams.set("group_by", "account_id");
  url.pathname = url.pathname.replace(/user_cost_report$/, "cost_report");
  return app.fetch(new Request(url, { method: "GET", headers: c.req.raw.headers }));
});

export default app;
