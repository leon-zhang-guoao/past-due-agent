import { useRef, type ReactNode } from "react";
import { defineCatalog } from "@json-render/core";
import { JSONUIProvider, Renderer, defineRegistry, useBoundProp } from "@json-render/react";
import { schema } from "@json-render/react/schema";
import { z } from "zod";
import type {
  ActionRendererAdapter,
  ActionRendererContext,
  ActionRendererFormContext,
  ActionRendererSpec,
} from "./action-renderers";

export const JSON_RENDER_ACTION_CAPABILITY = {
  id: "com.json-render.ui",
  version: "1.0.0",
} as const;

const MAX_ELEMENTS = 100;
const MAX_TEXT_LENGTH = 4_000;
const FORM_PATH = /^\/form(?:\/[A-Za-z0-9_-]+)*$/;
const FORM_VALUE_PATH = /^\/form\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

const catalog = defineCatalog(schema, {
  components: {
    Stack: {
      props: z.object({ gap: z.enum(["sm", "md", "lg"]).optional() }),
      description: "A vertical layout container.",
    },
    Text: {
      props: z.object({ text: z.string().max(MAX_TEXT_LENGTH), tone: z.enum(["default", "muted", "danger"]).optional() }),
      description: "Read-only plain text. It never interprets HTML.",
    },
    Field: {
      props: z.object({ label: z.string().max(240), hint: z.string().max(1_000).optional() }),
      description: "A labelled container for one input.",
    },
    Input: {
      props: z.object({ value: z.any(), placeholder: z.string().max(240).optional(), type: z.enum(["text", "number"]).optional() }),
      description: "A text or number input. Bind value only to a /form/... state path.",
    },
    Textarea: {
      props: z.object({ value: z.any(), placeholder: z.string().max(240).optional(), rows: z.number().int().min(2).max(12).optional() }),
      description: "A multiline input. Bind value only to a /form/... state path.",
    },
    Select: {
      props: z.object({ value: z.any(), options: z.array(z.object({ label: z.string().max(160), value: z.string().max(240) })).min(1).max(50) }),
      description: "A select input. Bind value only to a /form/... state path.",
    },
    Checkbox: {
      props: z.object({ checked: z.any(), label: z.string().max(240) }),
      description: "A boolean input. Bind checked only to a /form/... state path.",
    },
  },
  actions: {},
});

const { registry } = defineRegistry(catalog, {
  components: {
    Stack: ({ props, children }) => <div className={props.gap === "lg" ? "space-y-4" : props.gap === "sm" ? "space-y-1" : "space-y-2"}>{children}</div>,
    Text: ({ props }) => <p className={props.tone === "danger" ? "text-sm text-danger" : props.tone === "muted" ? "text-sm text-fg-muted" : "text-sm text-fg"}>{props.text}</p>,
    Field: ({ props, children }) => <label className="block space-y-1 text-sm text-fg"><span className="font-medium">{props.label}</span>{children}{props.hint && <span className="block text-xs text-fg-muted">{props.hint}</span>}</label>,
    Input: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp(props.value, bindings?.value);
      return <input className="input w-full" type={props.type ?? "text"} value={value == null ? "" : String(value)} placeholder={props.placeholder ?? ""} onChange={(event) => setValue(props.type === "number" && event.target.value !== "" ? Number(event.target.value) : event.target.value)} />;
    },
    Textarea: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp(props.value, bindings?.value);
      return <textarea className="min-h-24 w-full rounded-md border border-border bg-bg p-2 text-sm" rows={props.rows ?? 4} value={value == null ? "" : String(value)} placeholder={props.placeholder ?? ""} onChange={(event) => setValue(event.target.value)} />;
    },
    Select: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp(props.value, bindings?.value);
      return <select className="input w-full" value={value == null ? "" : String(value)} onChange={(event) => setValue(event.target.value)}><option value="" disabled>Select…</option>{props.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>;
    },
    Checkbox: ({ props, bindings }) => {
      const [checked, setChecked] = useBoundProp(props.checked, bindings?.checked);
      return <label className="flex items-center gap-2 text-sm text-fg"><input type="checkbox" checked={Boolean(checked)} onChange={(event) => setChecked(event.target.checked)} />{props.label}</label>;
    },
  },
});

type JsonRenderActionPayload = {
  spec: unknown;
  initial_state?: Record<string, unknown>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isSafeActionSpec(value: unknown): boolean {
  const spec = record(value);
  const elements = record(spec?.elements);
  if (!spec || typeof spec.root !== "string" || !elements || Object.keys(elements).length > MAX_ELEMENTS) return false;
  for (const element of Object.values(elements)) {
    const node = record(element);
    if (!node || "on" in node || "watch" in node || "repeat" in node) return false;
    if (!safeValue(node.props)) return false;
  }
  return catalog.validate(spec).success;
}

function safeValue(value: unknown): boolean {
  if (value === null || ["string", "number", "boolean"].includes(typeof value)) return true;
  if (Array.isArray(value)) return value.length <= MAX_ELEMENTS && value.every(safeValue);
  const object = record(value);
  if (!object) return false;
  const keys = Object.keys(object);
  if (keys.some((key) => key === "__proto__" || key === "constructor" || key === "prototype")) return false;
  if (keys.length === 1 && typeof object.$bindState === "string") return FORM_PATH.test(object.$bindState);
  if (keys.length === 1 && typeof object.$state === "string") return FORM_PATH.test(object.$state);
  return keys.every((key) => !key.startsWith("$") && safeValue(object[key]));
}

export function isJsonRenderActionPayload(value: unknown): value is JsonRenderActionPayload {
  const payload = record(value);
  return Boolean(payload && isSafeActionSpec(payload.spec) && (!payload.initial_state || record(payload.initial_state)));
}

function setPointer(root: Record<string, unknown>, pointer: string, value: unknown) {
  const segments = pointer.split("/").slice(1);
  let cursor = root;
  for (const segment of segments.slice(0, -1)) {
    const current = record(cursor[segment]);
    cursor[segment] = current ?? {};
    cursor = cursor[segment] as Record<string, unknown>;
  }
  if (segments.length) cursor[segments.at(-1)!] = value;
}

function JsonRenderActionContent({
  payload,
  context,
}: {
  payload: JsonRenderActionPayload;
  context: ActionRendererContext | ActionRendererFormContext;
}) {
  const initial = record(context.mode === "form" ? context.value : undefined)
    ?? record(payload.initial_state?.form)
    ?? {};
  const form = useRef<Record<string, unknown>>(structuredClone(initial));

  return <JSONUIProvider
    registry={registry}
    initialState={{ ...(payload.initial_state ?? {}), form: form.current }}
    onStateChange={(changes) => {
      if (context.mode !== "form") return;
      for (const change of changes) {
        // JSONUIProvider reports its initial /form object as a state change.
        // The Console result contract is the form's contents, not a nested
        // { form: ... } wrapper, so only apply descendants of /form.
        if (FORM_VALUE_PATH.test(change.path)) {
          setPointer(form.current, change.path.slice("/form".length), change.value);
        }
      }
      context.onChange(structuredClone(form.current));
    }}
  >
    <Renderer spec={payload.spec as never} registry={registry} fallback={() => <p className="text-sm text-danger">Unsupported Json-render component.</p>} />
  </JSONUIProvider>;
}

function payloadFor(spec: ActionRendererSpec): JsonRenderActionPayload | undefined {
  return isJsonRenderActionPayload(spec.payload) ? spec.payload : undefined;
}

function render(spec: ActionRendererSpec, context: ActionRendererContext | ActionRendererFormContext): ReactNode {
  const payload = payloadFor(spec);
  return payload ? <JsonRenderActionContent key={context.action.id} payload={payload} context={context} /> : null;
}

/**
 * Console adapter for the third-party Json-render Spec contract. It deliberately
 * exposes no Json-render actions, functions, watchers, navigation, or network.
 */
export const jsonRenderActionRenderer: ActionRendererAdapter = {
  ...JSON_RENDER_ACTION_CAPABILITY,
  canRender: (spec) => spec.mode === "evidence" || spec.mode === "form"
    ? isJsonRenderActionPayload(spec.payload)
    : false,
  renderEvidence: render,
  renderForm: render,
};
