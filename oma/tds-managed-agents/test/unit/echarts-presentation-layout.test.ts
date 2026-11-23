import { describe, expect, it } from "vitest";
import {
  eChartsPresentationLayout,
  withEChartsPresentationDefaults,
} from "@open-managed-agents/presentation-adapter-echarts";

describe("ECharts presentation layout", () => {
  it("uses a compact card and safe visual defaults for a funnel", () => {
    const option = { series: [{ type: "funnel", label: { formatter: "{b}: {@opportunities}" } }] };

    expect(eChartsPresentationLayout(option)).toEqual({
      maxWidth: 896,
      height: 360,
    });
    expect(withEChartsPresentationDefaults(option).series).toEqual([{
      type: "funnel",
      left: "22%",
      right: "22%",
      top: 36,
      bottom: 28,
      gap: 5,
      minSize: "18%",
      maxSize: "92%",
      label: { position: "inside", fontWeight: 600, formatter: "{b}: {@opportunities}" },
    }]);
  });

  it("uses a compact, taller card for a multi-gauge dashboard", () => {
    const option = { series: [{ type: "gauge" }, { type: "gauge" }, { type: "gauge" }, { type: "gauge" }] };

    expect(eChartsPresentationLayout(option)).toEqual({
      maxWidth: 768,
      height: 420,
    });
  });
});
