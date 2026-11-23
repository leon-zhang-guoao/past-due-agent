import type { ReactNode } from "react";
import type {
  ExtensionPresentationBlock,
  PresentationRendererCapability,
} from "@open-managed-agents/api-types";

/** App-owned host for independently published presentation adapters. */
export interface PresentationRenderer {
  capability: PresentationRendererCapability;
  canRender?: (block: ExtensionPresentationBlock) => boolean;
  render: (block: ExtensionPresentationBlock) => ReactNode;
}

export interface PresentationRendererRegistry {
  capabilities(): PresentationRendererCapability[];
  find(block: ExtensionPresentationBlock): PresentationRenderer | undefined;
}

export function createPresentationRendererRegistry(
  renderers: readonly PresentationRenderer[],
): PresentationRendererRegistry {
  const byCapability = new Map(
    renderers.map((renderer) => [`${renderer.capability.renderer}@${renderer.capability.version}`, renderer]),
  );
  return {
    capabilities: () => renderers.map(({ capability }) => capability),
    find: (block) => {
      const renderer = byCapability.get(`${block.renderer}@${block.renderer_version}`);
      return renderer?.canRender?.(block) === false ? undefined : renderer;
    },
  };
}
