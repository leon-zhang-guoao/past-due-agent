import type { ReactNode } from "react";
import type { ActionRequest } from "./action-requests";

export type ActionRendererMode = "evidence" | "form";

/**
 * Renderer-owned payload carried by a pending action. OMA owns only this
 * envelope; the adapter owns the payload schema and its visual semantics.
 */
export interface ActionRendererSpec {
  id: string;
  version: string;
  mode: ActionRendererMode;
  payload: unknown;
  /** Wire-format spelling used by the platform descriptor. */
  fallback_markdown?: string;
  /** Legacy Console spelling, accepted for pre-P6 descriptors. */
  fallbackMarkdown?: string;
}

export interface ActionRendererEvidenceContext {
  action: ActionRequest;
  mode: "evidence";
  readOnly: true;
}

export interface ActionRendererFormContext {
  action: ActionRequest;
  mode: "form";
  readOnly: false;
  value: unknown;
  onChange: (value: unknown) => void;
}

export type ActionRendererContext = ActionRendererEvidenceContext | ActionRendererFormContext;

/** A deliberately small seam for independently shipped action UI adapters. */
export interface ActionRendererAdapter {
  readonly id: string;
  readonly version: string;
  canRender?: (spec: ActionRendererSpec) => boolean;
  renderEvidence?: (
    spec: ActionRendererSpec,
    context: ActionRendererEvidenceContext,
  ) => ReactNode;
  renderForm?: (
    spec: ActionRendererSpec,
    context: ActionRendererFormContext,
  ) => ReactNode;
}

export interface ActionRendererRegistry {
  find(spec: ActionRendererSpec): ActionRendererAdapter | undefined;
}

export function createActionRendererRegistry(
  adapters: readonly ActionRendererAdapter[],
): ActionRendererRegistry {
  const byCapability = new Map(
    adapters.map((adapter) => [`${adapter.id}@${adapter.version}`, adapter]),
  );

  return {
    find: (spec) => {
      const adapter = byCapability.get(`${spec.id}@${spec.version}`);
      return adapter?.canRender?.(spec) === false ? undefined : adapter;
    },
  };
}
