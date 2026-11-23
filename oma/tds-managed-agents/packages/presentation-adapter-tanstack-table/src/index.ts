import { z } from "zod";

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

export const TANSTACK_TABLE_PRESENTATION_CAPABILITY = {
  renderer: "dev.tanstack.table",
  version: "1.0.0",
} as const satisfies PresentationRendererCapability;

export type TableCellValue = string | number | boolean | null;

/** Keep formatted percentages and currency values sortable as numbers. */
export function numericTableCellValue(value: TableCellValue | undefined): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || !/^[+-]?(?:[$€£¥]\s*)?\d[\d,]*(?:\.\d+)?\s*%?$/.test(value.trim())) return undefined;
  const parsed = Number(value.replace(/[$€£¥,%\s]/g, ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}
export type TanstackTablePayload = {
  columns: Array<{ key: string; label: string; align?: "left" | "right" | "center" }>;
  rows: Array<Record<string, TableCellValue>>;
  initial_sort?: { key: string; direction: "asc" | "desc" };
};

export function tanstackTablePayloadFor(
  block: ExtensionPresentationBlock,
): TanstackTablePayload | undefined {
  const payload = block.payload;
  if (!Array.isArray(payload.columns) || payload.columns.length === 0
    || !payload.columns.every((column) => typeof column === "object" && column !== null
      && typeof (column as { key?: unknown }).key === "string"
      && typeof (column as { label?: unknown }).label === "string")
    || !Array.isArray(payload.rows)
    || !payload.rows.every((row) => typeof row === "object" && row !== null && !Array.isArray(row))) {
    return undefined;
  }
  return payload as TanstackTablePayload;
}

export function isTanstackTablePresentationBlock(block: ExtensionPresentationBlock): boolean {
  return tanstackTablePayloadFor(block) !== undefined;
}

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST: PresentationAdapterManifest = {
  ...TANSTACK_TABLE_PRESENTATION_CAPABILITY,
  purpose: "Sortable detail tables for records, comparisons, and audit-friendly analysis.",
  instructions: "Use for detailed values or when users need to compare exact records. Keep rows to the most relevant results and use column kinds/labels to make numbers understandable.",
  payloadSchema: z.object({
    columns: z.array(z.object({ key: z.string().min(1), label: z.string().min(1), align: z.enum(["left", "right", "center"]).optional() })).min(1).max(20),
    rows: z.array(z.record(z.string(), scalar)).min(1).max(500),
    initial_sort: z.object({ key: z.string().min(1), direction: z.enum(["asc", "desc"]) }).optional(),
  }).superRefine((payload, ctx) => {
    const keys = new Set(payload.columns.map((column) => column.key));
    if (keys.size !== payload.columns.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["columns"], message: "Table column keys must be unique." });
    }
    payload.rows.forEach((row, index) => {
      for (const key of keys) {
        if (!(key in row)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["rows", index, key], message: `Column ${key} is missing from this row.` });
      }
    });
    if (payload.initial_sort && !keys.has(payload.initial_sort.key)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["initial_sort", "key"], message: "Initial sort key must name a table column." });
    }
  }),
  example: { columns: [{ key: "country", label: "Country" }, { key: "ratio", label: "Past-due ratio", align: "right" }], rows: [{ country: "US", ratio: "13.9%" }, { country: "CA", ratio: "17.4%" }], initial_sort: { key: "ratio", direction: "desc" } },
};
