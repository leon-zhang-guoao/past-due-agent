# Response renderer test data

Upload either file to a Session, then ask the Agent to analyze it. Use the
Sparkles action, **Render latest response**, after it has returned a response.

- `pastdue-country-daily.json` — 18 daily snapshots for US and CA. It has
  time, country, ratio, counts, threshold, and status fields. Good prompts:
  - "Summarize the trend by country and identify days above threshold."
  - "Compare the latest snapshot with the prior day and show a trend chart."
- `pastdue-vendor-detail.csv` — 24 vendor-level records across countries,
  business units, owners, aging buckets, and risk categories. Good prompts:
  - "Create a ranked past-due risk review by vendor and country."
  - "Show the records that require action, including owner and recommended action."
- `pastdue-monitor-mixed.json` — one combined report containing an executive
  snapshot, daily trend, vendor-risk detail, and field notes. Good prompt:
  - "Give me an executive summary, a country trend chart, and a sortable table
    of triggered vendors with the next action."

Expected presentation mix:

- `dev.tanstack.table` for sortable detailed comparisons and ranked records.
- `io.vega-lite.chart` for daily country trends, country comparisons, and
  threshold-aware visualizations.

The files contain fictitious data only.
# Presentation renderer fixtures

Upload any of these files to a session whose Agent has the matching response
renderer enabled, then ask the prompt shown below. They are deliberately
business-shaped inputs: the Agent should choose the renderer that best matches
each section rather than rendering every value as a chart.

| File | Enable | Suggested prompt | Expected output |
|---|---|---|---|
| `pastdue-country-daily.json` | Vega-Lite + TanStack | "Analyze the latest country risk and visualize the daily trend." | Markdown, table, Vega-Lite trend |
| `echarts-business-dashboard.json` | Apache ECharts + TanStack | "Create an executive sales dashboard. Use the most suitable chart for each insight." | Markdown, table, ECharts bar/line, funnel, and Sankey or heatmap where useful |
| `mermaid-approval-workflow.json` | Mermaid diagrams | "Explain this approval workflow and draw the future-state process." | Markdown plus Mermaid flowchart |
| `mixed-operations-monitor.json` | Apache ECharts + Mermaid + TanStack | "Give an operations review: metrics, bottlenecks, and the escalation path." | Markdown, table, ECharts chart, Mermaid diagram |
| `echarts-supply-network.json` | Apache ECharts | "Analyze supply-flow concentration and render a Sankey diagram." | Markdown plus ECharts Sankey |
| `echarts-capacity-heatmap.json` | Apache ECharts + TanStack | "Find capacity hotspots and visualize utilization by center and day." | Markdown, table, ECharts heatmap |
| `echarts-service-gauges.json` | Apache ECharts + TanStack | "Create an operations scorecard; use gauges only where they clarify current performance." | Markdown, table, ECharts gauge and optional trend |
| `vega-customer-profitability.json` | Vega-Lite + TanStack | "Find unprofitable or declining customers and visualize profitability versus growth." | Markdown, table, Vega-Lite scatter/bubble chart |
| `mermaid-incident-escalation.json` | Mermaid diagrams | "Explain the escalation timing and draw the P1 incident workflow." | Markdown plus Mermaid flowchart |

### Chart-specific prompts

The Apache ECharts fixture set is intended to verify third-party option
contracts, not a Console-owned chart grammar. When asking for a funnel chart,
explicitly require ECharts dataset mappings: `encode.itemName` for the stage
and `encode.value` for the numeric measure. Example:

> From `echarts-business-dashboard.json`, draw the sales funnel using
> opportunities. Use `encode.itemName: "stage"` and
> `encode.value: "opportunities"`.

For the other fixtures, suitable prompts are:

- "Use a Sankey diagram for the supplier-to-customer flow and show at-risk lanes."
- "Use a heatmap for center/day utilization; flag values at or above 92%."
- "Use a gauge for current SLA metrics and a table for target gaps."
- "Use a scatter plot: revenue on x, margin on y, color by health, and size by growth."
