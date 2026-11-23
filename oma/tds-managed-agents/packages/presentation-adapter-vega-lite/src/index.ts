import { z } from "zod";

/** A deliberately structural envelope so hosts do not need OMA API types. */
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

export const VEGA_LITE_PRESENTATION_CAPABILITY = {
  renderer: "io.vega-lite.chart",
  version: "1.0.0",
} as const satisfies PresentationRendererCapability;

type VegaLiteSpec = Record<string, any>;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function vegaLiteSpecFor(block: ExtensionPresentationBlock): VegaLiteSpec | undefined {
  return record(block.payload.spec ?? block.payload) as VegaLiteSpec | undefined;
}

export function isVegaLitePresentationBlock(block: ExtensionPresentationBlock): boolean {
  const spec = vegaLiteSpecFor(block);
  return spec !== undefined && typeof spec.mark !== "undefined" && record(spec.encoding) !== undefined;
}

/**
 * Portable chart defaults and data preparation. Hosts own card styling while
 * this adapter owns safe Vega-Lite data normalization and chart defaults.
 */
export function withVegaLitePresentationDefaults(
  block: ExtensionPresentationBlock,
): VegaLiteSpec | undefined {
  const source = vegaLiteSpecFor(block);
  if (!source) return undefined;
  const spec = structuredClone(source);
  const x = record(spec.encoding?.x) as VegaLiteSpec | undefined;
  const y = record(spec.encoding?.y) as VegaLiteSpec | undefined;
  if (x?.field && x.type === "temporal") {
    spec.encoding = {
      ...spec.encoding,
      x: {
        ...x,
        axis: { title: x.title ?? "Date", format: "%b %d", ...record(x.axis) },
        tooltip: true,
      },
    };
  }
  return {
    ...spec,
    $schema: "https://vega.github.io/schema/vega-lite/v6.json",
    width: spec.width ?? 720,
    height: spec.height ?? 300,
    autosize: { type: "fit", contains: "padding", resize: true, ...record(spec.autosize) },
    encoding: {
      ...spec.encoding,
      y: {
        ...y,
        type: y?.type ?? "quantitative",
        axis: { title: y?.title ?? block.title ?? y?.field, ...record(y?.axis) },
        tooltip: true,
      },
    },
    config: {
      background: "transparent",
      axis: { gridColor: "#e5e7eb", labelColor: "#6b7280" },
      ...record(spec.config),
    },
  };
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const field = z.object({
  field: z.string().min(1),
  type: z.enum(["quantitative", "temporal", "nominal", "ordinal"]),
  title: z.string().optional(),
}).passthrough();

export const VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST: PresentationAdapterManifest = {
  ...VEGA_LITE_PRESENTATION_CAPABILITY,
  purpose: "Business charts for trends, comparisons, distributions, and grouped series.",
  instructions: "Use when a visual relationship is clearer than a table. Put inline rows in payload.spec.data.values. Use a line chart for time trends, a bar chart for comparisons, and color.field for independent series. Do not use URLs, expressions, scripts, or external data.",
  payloadSchema: z.object({
    spec: z.object({
      data: z.object({ values: z.array(z.record(z.string(), scalar)).min(1).max(500) }),
      mark: z.union([z.enum(["line", "bar", "point", "area"]), z.object({ type: z.enum(["line", "bar", "point", "area"]) })]),
      encoding: z.object({ x: field, y: field, color: field.optional(), detail: field.optional(), tooltip: z.array(field).optional() }),
      title: z.string().optional(),
    }).passthrough().superRefine((spec, ctx) => {
      const encoded = [spec.encoding.x, spec.encoding.y, spec.encoding.color, spec.encoding.detail, ...(spec.encoding.tooltip ?? [])]
        .filter((entry): entry is typeof spec.encoding.x => entry !== undefined);
      spec.data.values.forEach((row, index) => {
        for (const entry of encoded) {
          const value = row[entry.field];
          if (value === undefined) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["data", "values", index, entry.field], message: `Encoded field ${entry.field} is missing from this row.` });
          } else if (entry.type === "quantitative" && value !== null && (typeof value !== "number" || !Number.isFinite(value))) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["data", "values", index, entry.field], message: `Quantitative field ${entry.field} must be numeric.` });
          }
        }
      });
    }),
  }),
  example: {
    spec: { data: { values: [{ date: "2026-08-24", country: "US", ratio: 0.12 }, { date: "2026-08-25", country: "US", ratio: 0.14 }] }, mark: { type: "line" }, encoding: { x: { field: "date", type: "temporal" }, y: { field: "ratio", type: "quantitative" }, color: { field: "country", type: "nominal" } } },
  },
};
