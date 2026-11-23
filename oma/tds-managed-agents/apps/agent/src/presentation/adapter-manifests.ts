import type { PresentationRendererCapability } from "@open-managed-agents/shared";
import {
  ECHARTS_PRESENTATION_ADAPTER_MANIFEST,
  type PresentationAdapterManifest,
} from "@open-managed-agents/presentation-adapter-echarts";
import { VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-vega-lite";
import { TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-tanstack-table";
import { MERMAID_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-mermaid";

export type AgentPresentationRendererManifest = PresentationAdapterManifest;

export const PRESENTATION_ADAPTER_MANIFESTS: readonly AgentPresentationRendererManifest[] = [
  VEGA_LITE_PRESENTATION_ADAPTER_MANIFEST,
  TANSTACK_TABLE_PRESENTATION_ADAPTER_MANIFEST,
  ECHARTS_PRESENTATION_ADAPTER_MANIFEST,
  MERMAID_PRESENTATION_ADAPTER_MANIFEST,
];

export function resolvePresentationAdapterManifests(
  capabilities: readonly PresentationRendererCapability[],
): AgentPresentationRendererManifest[] {
  const enabled = new Set(capabilities.map((capability) => `${capability.renderer}@${capability.version}`));
  return PRESENTATION_ADAPTER_MANIFESTS.filter((manifest) => enabled.has(`${manifest.renderer}@${manifest.version}`));
}
