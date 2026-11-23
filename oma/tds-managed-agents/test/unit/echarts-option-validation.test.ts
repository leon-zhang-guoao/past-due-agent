import { describe, expect, it } from "vitest";
import { eChartsOptionIssue } from "@open-managed-agents/presentation-adapter-echarts";

describe("ECharts funnel validation", () => {
  it("identifies a dataset funnel with no item-name and value mapping", () => {
    expect(eChartsOptionIssue({
      dataset: { source: [{ stage: "Qualified pipeline", opportunities: 1240 }] },
      series: [{ type: "funnel", encode: { tooltip: ["stage", "opportunities"] } }],
    })).toContain("encode.itemName and encode.value");
  });

  it("accepts a dataset funnel with explicit ECharts mappings", () => {
    expect(eChartsOptionIssue({
      dataset: { source: [{ stage: "Qualified pipeline", opportunities: 1240 }] },
      series: [{ type: "funnel", encode: { itemName: "stage", value: "opportunities" } }],
    })).toBeUndefined();
  });

  it("rejects the object-valued {c} label placeholder for dataset funnels", () => {
    expect(eChartsOptionIssue({
      dataset: { source: [{ stage: "Qualified pipeline", opportunities: 1240 }] },
      series: [{
        type: "funnel",
        encode: { itemName: "stage", value: "opportunities" },
        label: { formatter: "{b}: {c}" },
      }],
    })).toContain("cannot use {c}");
    expect(eChartsOptionIssue({
      dataset: { source: [{ stage: "Qualified pipeline", opportunities: 1240 }] },
      series: [{
        type: "funnel",
        encode: { itemName: "stage", value: "opportunities" },
        label: { formatter: "{b}: {@opportunities}" },
      }],
    })).toBeUndefined();
  });

  it("identifies an oversized four-gauge dashboard before its dials overlap", () => {
    expect(eChartsOptionIssue({
      series: [
        { type: "gauge", center: ["20%", "35%"], radius: "35%", data: [{ value: 93.7, name: "On-time delivery" }] },
        { type: "gauge", center: ["80%", "35%"], radius: "35%", data: [{ value: 98.6, name: "Order fill rate" }] },
        { type: "gauge", center: ["20%", "80%"], radius: "35%", data: [{ value: 87.4, name: "First response SLA" }] },
        { type: "gauge", center: ["80%", "80%"], radius: "35%", data: [{ value: 99.3, name: "Inventory accuracy" }] },
      ],
    })).toContain("compact radius");
  });

  it("accepts a compact four-gauge layout", () => {
    expect(eChartsOptionIssue({
      series: [
        { type: "gauge", center: ["25%", "30%"], radius: "20%", axisLabel: { show: false } },
        { type: "gauge", center: ["75%", "30%"], radius: "20%", axisLabel: { show: false } },
        { type: "gauge", center: ["25%", "74%"], radius: "20%", axisLabel: { show: false } },
        { type: "gauge", center: ["75%", "74%"], radius: "20%", axisLabel: { show: false } },
      ],
    })).toBeUndefined();
  });
});
