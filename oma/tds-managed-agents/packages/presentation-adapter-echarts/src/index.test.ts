import { describe, expect, it } from "vitest";
import { ECHARTS_PRESENTATION_ADAPTER_MANIFEST } from "./index";

const heatmapData = [[0, 0, 78], [1, 0, 84]];

describe("ECharts presentation adapter", () => {
  it("rejects a Cartesian heatmap without category axes", () => {
    const result = ECHARTS_PRESENTATION_ADAPTER_MANIFEST.payloadSchema.safeParse({
      option: { series: [{ type: "heatmap", data: heatmapData }] },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        "Cartesian heatmap charts require xAxis and yAxis category definitions.",
      );
    }
  });

  it("accepts a heatmap with explicit category axes and a visual scale", () => {
    const result = ECHARTS_PRESENTATION_ADAPTER_MANIFEST.payloadSchema.safeParse({
      option: {
        xAxis: { type: "category", data: ["Mon", "Tue"] },
        yAxis: { type: "category", data: ["Dallas"] },
        visualMap: { min: 0, max: 100 },
        series: [{ type: "heatmap", data: heatmapData }],
      },
    });

    expect(result.success).toBe(true);
  });
});
