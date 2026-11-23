import { z } from "zod";

/**
 * Minimal host-neutral presentation envelope. It is intentionally structural
 * so this package can be consumed without installing OMA's full API types.
 */
export type ExtensionPresentationBlock = {
  type: "extension";
  renderer: string;
  renderer_version: string;
  title?: string;
  payload: Record<string, unknown>;
  fallback_markdown: string;
};

export type PresentationRendererCapability = {
  renderer: string;
  version: string;
};

export type PresentationAdapterManifest = PresentationRendererCapability & {
  purpose: string;
  instructions: string;
  payloadSchema: z.ZodType<Record<string, unknown>>;
  example: Record<string, unknown>;
};

export const ECHARTS_PRESENTATION_CAPABILITY = {
  renderer: "org.apache.echarts",
  version: "1.0.0",
} as const satisfies PresentationRendererCapability;

type EChartsOption = Record<string, unknown>;
type EChartsSeries = Record<string, unknown>;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function series(option: EChartsOption): EChartsSeries[] {
  return Array.isArray(option.series)
    ? option.series.flatMap((item) => {
      const definition = record(item);
      return definition ? [definition] : [];
    })
    : [];
}

function axes(option: EChartsOption, key: "xAxis" | "yAxis"): Record<string, unknown>[] {
  const value = option[key];
  const definitions = Array.isArray(value) ? value : [value];
  return definitions.flatMap((definition) => {
    const axis = record(definition);
    return axis ? [axis] : [];
  });
}

function hasCategoryAxis(option: EChartsOption, key: "xAxis" | "yAxis"): boolean {
  return axes(option, key).some(
    (axis) => axis.type === "category" && Array.isArray(axis.data) && axis.data.length > 0,
  );
}

function cartesianHeatmapIssue(option: EChartsOption): string | undefined {
  const cartesianHeatmap = series(option).some(
    (definition) => definition.type === "heatmap"
      && (definition.coordinateSystem === undefined || definition.coordinateSystem === "cartesian2d"),
  );
  if (!cartesianHeatmap) return undefined;
  if (!hasCategoryAxis(option, "xAxis") || !hasCategoryAxis(option, "yAxis")) {
    return "Cartesian heatmap charts require xAxis and yAxis category definitions.";
  }
  return undefined;
}

export function eChartsOptionFor(
  block: ExtensionPresentationBlock,
): EChartsOption | undefined {
  return record(block.payload.option);
}

export function isEChartsPresentationBlock(
  block: ExtensionPresentationBlock,
): boolean {
  return eChartsOptionFor(block) !== undefined;
}

/**
 * Human-readable diagnostics shared by hosts before ECharts attempts to render.
 * The authoritative rejection remains the manifest schema below.
 */
export function eChartsOptionIssue(option: EChartsOption): string | undefined {
  const heatmapIssue = cartesianHeatmapIssue(option);
  if (heatmapIssue) return heatmapIssue;
  const dataset = record(option.dataset);
  const source = dataset?.source;
  if (Array.isArray(source)) {
    for (const definition of series(option)) {
      if (definition.type !== "funnel" || definition.data !== undefined) continue;
      const encode = record(definition.encode);
      if (typeof encode?.itemName !== "string" || typeof encode.value !== "string") {
        return "Dataset-backed funnel charts require encode.itemName and encode.value.";
      }
      const label = record(definition.label);
      if (typeof label?.formatter === "string" && label.formatter.includes("{c}")) {
        return "Dataset-backed funnel labels cannot use {c}; use a value dimension such as {b}: {@opportunities}.";
      }
    }
  }

  const gauges = series(option).filter((definition) => definition.type === "gauge");
  if (gauges.length >= 3) {
    for (const definition of gauges) {
      const radius = typeof definition.radius === "string"
        ? /^(\d+(?:\.\d+)?)%$/.exec(definition.radius)
        : null;
      if (!radius || Number(radius[1]) > 20) {
        return "Dashboards with 3 or more gauges require a compact radius of 20% or less.";
      }
      if (!Array.isArray(definition.center) || definition.center.length !== 2) {
        return "Each gauge in a multi-gauge dashboard requires an explicit two-dimensional center.";
      }
      if (record(definition.axisLabel)?.show !== false) {
        return "Multi-gauge dashboards must set axisLabel.show to false to prevent collisions.";
      }
    }
  }
  return undefined;
}

export type EChartsPresentationLayout = {
  maxWidth: number | undefined;
  height: number;
};

/** Host-neutral visual policy. Hosts choose their own card/chrome styling. */
export function eChartsPresentationLayout(option: EChartsOption): EChartsPresentationLayout {
  const definitions = series(option);
  if (definitions.some((definition) => definition.type === "funnel")) {
    return { maxWidth: 896, height: 360 };
  }
  if (definitions.filter((definition) => definition.type === "gauge").length >= 3) {
    return { maxWidth: 768, height: 420 };
  }
  return { maxWidth: undefined, height: 320 };
}

export function eChartsTooltipTrigger(option: EChartsOption): "axis" | "item" {
  return series(option).some((definition) => definition.type === "pie") ? "item" : "axis";
}

/**
 * Safe defaults only. This deliberately preserves the library-owned option
 * contract and does not turn OMA into an ECharts option-language owner.
 */
export function withEChartsPresentationDefaults(option: EChartsOption): EChartsOption {
  return {
    ...option,
    series: series(option).map((definition) => {
      if (definition.type !== "funnel") return definition;
      const label = record(definition.label);
      return {
        left: "22%",
        right: "22%",
        top: 36,
        bottom: 28,
        gap: 5,
        minSize: "18%",
        maxSize: "92%",
        ...definition,
        label: { position: "inside", fontWeight: 600, ...label },
      };
    }),
  };
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const echartsSeries = z.object({
  type: z.enum(["line", "bar", "pie", "scatter", "heatmap", "funnel", "gauge", "sankey", "graph"]),
  data: z.array(z.unknown()).optional(),
}).passthrough();

const echartsOption = z.object({
  series: z.array(echartsSeries).min(1).max(20),
  dataset: z.object({
    source: z.array(z.union([z.record(z.string(), scalar), z.array(scalar)])).min(1).max(2_000),
  }).optional(),
}).passthrough().superRefine((option, ctx) => {
  option.series.forEach((definition, seriesIndex) => {
    if (definition.type !== "pie") return;
    if (definition.data === undefined) {
      if (!option.dataset?.source) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", seriesIndex, "data"], message: "Pie series require inline data or a dataset." });
      } else {
        const encode = record(definition.encode);
        if (typeof encode?.itemName !== "string" || typeof encode.value !== "string") {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", seriesIndex, "encode"], message: "Dataset-backed pie charts require encode.itemName and encode.value." });
        } else {
          option.dataset.source.forEach((row, rowIndex) => {
            const values = record(row);
            if (!values) return; // Array-form datasets have their own header mapping.
            const name = values[encode.itemName as string];
            const value = values[encode.value as string];
            if (typeof name !== "string" || !name.trim()
              || typeof value !== "number" || !Number.isFinite(value) || value < 0) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["dataset", "source", rowIndex], message: "Dataset-backed pie slices require a name and a finite nonnegative numeric value." });
            }
          });
        }
      }
      return;
    }
    if (definition.data.length === 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", seriesIndex, "data"], message: "Pie series need at least one slice." });
    }
    definition.data.forEach((item, itemIndex) => {
      const slice = record(item);
      if (typeof slice?.name !== "string" || !slice.name.trim()
        || typeof slice.value !== "number" || !Number.isFinite(slice.value) || slice.value < 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", seriesIndex, "data", itemIndex], message: "Pie slices require a name and a finite nonnegative numeric value." });
      }
    });
  });
  const heatmapIssue = cartesianHeatmapIssue(option);
  if (heatmapIssue) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["xAxis"],
      message: heatmapIssue,
    });
  }

  if (option.dataset?.source) {
    option.series.forEach((definition, index) => {
      if (definition.type !== "funnel" || definition.data !== undefined) return;
      const encode = record(definition.encode);
      if (typeof encode?.itemName === "string" && typeof encode.value === "string") return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["series", index, "encode"],
        message: "Funnel series using option.dataset.source requires encode.itemName and encode.value.",
      });
    });
    option.series.forEach((definition, index) => {
      if (definition.type !== "funnel" || definition.data !== undefined) return;
      const label = record(definition.label);
      if (typeof label?.formatter !== "string" || !label.formatter.includes("{c}")) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["series", index, "label", "formatter"],
        message: "Funnel labels backed by option.dataset.source cannot use {c}; reference the value dimension instead, for example {b}: {@opportunities}.",
      });
    });
  }

  const gauges = option.series.filter((definition) => definition.type === "gauge");
  if (gauges.length < 3) return;
  gauges.forEach((definition, index) => {
    const radius = typeof definition.radius === "string" ? /^(\d+(?:\.\d+)?)%$/.exec(definition.radius) : null;
    if (!radius || Number(radius[1]) > 20) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", index, "radius"], message: "Dashboards with 3 or more gauges require a compact radius of 20% or less to prevent overlapping dials." });
    }
    if (!Array.isArray(definition.center) || definition.center.length !== 2) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", index, "center"], message: "Each gauge in a multi-gauge dashboard requires an explicit two-dimensional center." });
    }
    if (record(definition.axisLabel)?.show !== false) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["series", index, "axisLabel", "show"], message: "Multi-gauge dashboards must set axisLabel.show to false so compact dials do not collide with metric names and values." });
    }
  });
});

export const ECHARTS_PRESENTATION_ADAPTER_MANIFEST: PresentationAdapterManifest = {
  ...ECHARTS_PRESENTATION_CAPABILITY,
  purpose: "Interactive business dashboards including combination charts, heatmaps, funnels, Sankey flows, and relationship views.",
  instructions: "Use when Vega-Lite cannot express a needed business visualization. For a few nonnegative categories that sum to one whole, use series: [{type: 'pie', data: [{name: 'A', value: 40}, {name: 'B', value: 60}]}]; use bars for comparisons and lines for trends. Put inline data in option.dataset.source or series.data. Use only the supported series types and do not use URLs, JavaScript functions, expressions, or external data. Cartesian heatmaps MUST define xAxis and yAxis as category axes with non-empty data labels; use visualMap to make the value scale understandable. For a funnel with option.dataset.source, encode MUST include itemName (the stage field) and value (the numeric field); tooltip alone does not map the funnel. In a dataset-backed funnel label formatter, do NOT use {c} because it is the row object; use the value dimension, for example {b}: {@opportunities}. For a dashboard with 3+ gauges, use a compact grid: each series MUST have radius 20% or less, an explicit center (for four gauges: [\"25%\", \"30%\"], [\"75%\", \"30%\"], [\"25%\", \"74%\"], [\"75%\", \"74%\"]), axisLabel: { show: false }, and title/detail offsetCenter values so the metric name and number sit inside the dial without overlapping.",
  payloadSchema: z.object({ option: echartsOption }),
  example: {
    option: {
      dataset: { source: [{ stage: "Qualified", opportunities: 1240 }, { stage: "Closed won", opportunities: 196 }] },
      series: [{ type: "funnel", encode: { itemName: "stage", value: "opportunities", tooltip: ["stage", "opportunities"] }, label: { formatter: "{b}: {@opportunities}" } }],
    },
  },
};
