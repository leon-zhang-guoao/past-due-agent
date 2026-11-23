# Apache ECharts presentation adapter

This package owns the `org.apache.echarts@1.0.0` adapter contract, not the
OMA platform protocol. It exports the Agent-facing manifest, payload schema,
generation guidance, diagnostics, and host-neutral layout policy.

An App may validate or generate a block with:

```ts
import { ECHARTS_PRESENTATION_ADAPTER_MANIFEST } from "@open-managed-agents/presentation-adapter-echarts";

ECHARTS_PRESENTATION_ADAPTER_MANIFEST.payloadSchema.parse({ option });
```

For React hosts, install the companion
`@open-managed-agents/presentation-adapter-echarts-react` package and render
`EChartsPresentationBlock`. The host supplies its own Markdown renderer and
visual chrome, so the adapter does not impose Console styling.

`renderer_version` is the payload-contract version. Package releases may add
safe visual improvements without changing it; a breaking payload change must
publish a new renderer contract version.
