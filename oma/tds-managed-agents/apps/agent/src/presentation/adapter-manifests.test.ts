import { describe, expect, it } from "vitest";
import { ECHARTS_PRESENTATION_ADAPTER_MANIFEST, eChartsTooltipTrigger } from "@open-managed-agents/presentation-adapter-echarts";
import { VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-vega-lite";
import { TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-tanstack-table";
import { MERMAID_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-mermaid";
import { numericTableCellValue } from "@open-managed-agents/presentation-adapter-tanstack-table";
import { withVegaLitePresentationDefaults } from "@open-managed-agents/presentation-adapter-vega-lite";
import dailyRisk from "../../../../test/fixtures/presentation-renderers/pastdue-country-daily.json";
import salesDashboard from "../../../../test/fixtures/presentation-renderers/echarts-business-dashboard.json";
import { PRESENTATION_ADAPTER_MANIFESTS, resolvePresentationAdapterManifests } from "./adapter-manifests.js";

describe("presentation adapter manifests", () => {
  it("only resolves capabilities that have an Agent-facing adapter manifest", () => {
    expect(resolvePresentationAdapterManifests([
      { renderer: "io.vega-lite.chart", version: "1.0.0" },
      { renderer: "example.uninstalled.renderer", version: "1.0.0" },
    ])).toEqual([expect.objectContaining({ renderer: "io.vega-lite.chart", version: "1.0.0" })]);
  });

  it("keeps every documented example valid for its adapter payload schema", () => {
    for (const manifest of PRESENTATION_ADAPTER_MANIFESTS) {
      expect(manifest.payloadSchema.safeParse(manifest.example).success, manifest.renderer).toBe(true);
    }
  });

  it("uses independently published adapter contracts without server copies", () => {
    expect(PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "io.vega-lite.chart"))
      .toBe(VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST);
    expect(PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "dev.tanstack.table"))
      .toBe(TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST);
    expect(PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "org.apache.echarts"))
      .toBe(ECHARTS_PRESENTATION_ADAPTER_MANIFEST);
    expect(PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "org.mermaid.diagram"))
      .toBe(MERMAID_PRESENTATION_ADAPTER_MANIFEST);
  });

  it("rejects an incomplete Vega-Lite payload instead of broadcasting a broken chart", () => {
    const vega = PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "io.vega-lite.chart");
    expect(vega?.payloadSchema.safeParse({ spec: { data: { values: [] } } }).success).toBe(false);
  });

  it("rejects Vega encodings that reference missing or nonnumeric row values", () => {
    const vega = VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST;
    const spec = { data: { values: [{ quarter: "Q1", revenue: 12 }] }, mark: "bar", encoding: {
      x: { field: "quarter", type: "nominal" }, y: { field: "revenue", type: "quantitative" },
    } };
    expect(vega.payloadSchema.safeParse({ spec }).success).toBe(true);
    expect(vega.payloadSchema.safeParse({ spec: { ...spec, encoding: { ...spec.encoding, x: { field: "missing", type: "nominal" } } } }).success).toBe(false);
    expect(vega.payloadSchema.safeParse({ spec: { ...spec, data: { values: [{ quarter: "Q1", revenue: "twelve" }] } } }).success).toBe(false);
  });

  it("preserves every source value when preparing a daily trend", () => {
    const spec = withVegaLitePresentationDefaults({
      type: "extension", renderer: "io.vega-lite.chart", renderer_version: "1.0.0", fallback_markdown: "Daily values: 10, 20.",
      payload: { spec: { data: { values: [{ date: "2026-08-10", value: 10 }, { date: "2026-08-10", value: 20 }] }, mark: "line", encoding: { x: { field: "date", type: "temporal" }, y: { field: "value", type: "quantitative" } } } },
    });
    expect(spec?.data.values.map((row: { value: number }) => row.value)).toEqual([10, 20]);
  });

  it("accepts an unchanged daily trend from the business fixture", () => {
    const spec = { data: { values: dailyRisk }, mark: "line", encoding: {
      x: { field: "snapshot_date", type: "temporal" },
      y: { field: "past_due_ratio", type: "quantitative" },
      color: { field: "country", type: "nominal" },
    } };
    expect(VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST.payloadSchema.safeParse({ spec }).success).toBe(true);
    const rendered = withVegaLitePresentationDefaults({ type: "extension", renderer: "io.vega-lite.chart", renderer_version: "1.0.0", fallback_markdown: "Daily past-due ratio by country.", payload: { spec } });
    expect(rendered?.data.values).toEqual(dailyRisk);
  });

  it("rejects table columns and sort keys absent from the rows", () => {
    const table = TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST;
    const columns = [{ key: "revenue", label: "Revenue" }];
    expect(table.payloadSchema.safeParse({ columns, rows: [{ revenue: 12 }], initial_sort: { key: "revenue", direction: "desc" } }).success).toBe(true);
    expect(table.payloadSchema.safeParse({ columns, rows: [{ profit: 12 }] }).success).toBe(false);
    expect(table.payloadSchema.safeParse({ columns, rows: [{ revenue: 12 }], initial_sort: { key: "profit", direction: "desc" } }).success).toBe(false);
  });

  it("sorts formatted percentages and currency by numeric value", () => {
    expect(numericTableCellValue("9.8%")).toBeLessThan(numericTableCellValue("12.3%")!);
    expect(numericTableCellValue("$1,250.00")).toBe(1250);
    expect(numericTableCellValue("Q1")).toBeUndefined();
  });

  it("requires finite nonnegative numbers in ECharts pie slices", () => {
    const echarts = ECHARTS_PRESENTATION_ADAPTER_MANIFEST;
    expect(echarts.payloadSchema.safeParse({ option: { series: [{ type: "pie", data: [{ name: "A", value: 40 }, { name: "B", value: 60 }] }] } }).success).toBe(true);
    expect(echarts.payloadSchema.safeParse({ option: { series: [{ type: "pie", data: [{ name: "A", value: "forty" }] }] } }).success).toBe(false);
    expect(echarts.payloadSchema.safeParse({ option: { series: [{ type: "pie", data: [{ name: "A", value: -1 }] }] } }).success).toBe(false);
    expect(echarts.payloadSchema.safeParse({ option: { dataset: { source: [{ category: "A", amount: 40 }] }, series: [{ type: "pie", encode: { itemName: "category", value: "amount" } }] } }).success).toBe(true);
    expect(echarts.payloadSchema.safeParse({ option: { dataset: { source: [{ category: "A", amount: "forty" }] }, series: [{ type: "pie", encode: { itemName: "category", value: "amount" } }] } }).success).toBe(false);
    expect(eChartsTooltipTrigger({ series: [{ type: "pie", data: [{ name: "A", value: 40 }] }] })).toBe("item");
  });

  it("accepts a part-to-whole pie derived from the sales fixture", () => {
    const totals = new Map<string, number>();
    for (const row of salesDashboard.monthly_revenue) totals.set(row.region, (totals.get(row.region) ?? 0) + row.revenue_m);
    const slices = [...totals].map(([name, value]) => ({ name, value }));
    expect(ECHARTS_PRESENTATION_ADAPTER_MANIFEST.payloadSchema.safeParse({ option: { series: [{ type: "pie", data: slices }] } }).success).toBe(true);
    expect(slices.reduce((sum, slice) => sum + slice.value, 0)).toBeCloseTo(salesDashboard.monthly_revenue.reduce((sum, row) => sum + row.revenue_m, 0));
  });

  it("requires funnel dataset mappings instead of letting ECharts render object values", () => {
    const echarts = PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "org.apache.echarts");
    const source = [{ stage: "Qualified pipeline", opportunities: 1240, value_m: 98.5 }];

    expect(echarts?.payloadSchema.safeParse({
      option: { dataset: { source }, series: [{ type: "funnel", encode: { tooltip: ["stage", "opportunities"] } }] },
    }).success).toBe(false);
    expect(echarts?.payloadSchema.safeParse({
      option: { dataset: { source }, series: [{ type: "funnel", encode: { itemName: "stage", value: "opportunities", tooltip: ["stage", "opportunities"] } }] },
    }).success).toBe(true);
    expect(echarts?.payloadSchema.safeParse({
      option: { dataset: { source }, series: [{ type: "funnel", encode: { itemName: "stage", value: "opportunities" }, label: { formatter: "{b}: {c}" } }] },
    }).success).toBe(false);
  });

  it("rejects oversized four-gauge layouts that overlap their labels and dials", () => {
    const echarts = PRESENTATION_ADAPTER_MANIFESTS.find((manifest) => manifest.renderer === "org.apache.echarts");
    expect(echarts?.payloadSchema.safeParse({
      option: {
        series: [
          { type: "gauge", center: ["20%", "35%"], radius: "35%", data: [{ value: 93.7, name: "On-time delivery" }] },
          { type: "gauge", center: ["80%", "35%"], radius: "35%", data: [{ value: 98.6, name: "Order fill rate" }] },
          { type: "gauge", center: ["20%", "80%"], radius: "35%", data: [{ value: 87.4, name: "First response SLA" }] },
          { type: "gauge", center: ["80%", "80%"], radius: "35%", data: [{ value: 99.3, name: "Inventory accuracy" }] },
        ],
      },
    }).success).toBe(false);
  });

  it("exposes published adapter contracts only when explicitly allowed", () => {
    expect(resolvePresentationAdapterManifests([
      { renderer: "io.vega-lite.chart", version: "1.0.0" },
      { renderer: "dev.tanstack.table", version: "1.0.0" },
      { renderer: "org.apache.echarts", version: "1.0.0" },
      { renderer: "org.mermaid.diagram", version: "1.0.0" },
    ])).toEqual([
      expect.objectContaining({ renderer: "io.vega-lite.chart", version: "1.0.0" }),
      expect.objectContaining({ renderer: "dev.tanstack.table", version: "1.0.0" }),
      expect.objectContaining({ renderer: "org.apache.echarts", version: "1.0.0" }),
      expect.objectContaining({ renderer: "org.mermaid.diagram", version: "1.0.0" }),
    ]);
  });
});
