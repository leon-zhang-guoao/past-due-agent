# OMA Presentation Envelope with App-owned Catalogs and Registries

Status: accepted
Date: 2026-09-02

OMA will keep a small, renderer-neutral presentation envelope as the cross-application contract for Agent output. The envelope carries Markdown, third-party renderer extensions, fallback content, provenance, and versioned renderer identifiers; OMA Core governs transport, validation, capability negotiation, authorization, session snapshots, and audit, but does not implement application UI components or own third-party payload semantics.

Applications own the runtime Registry that maps renderer identifiers to their local UI implementations. Third-party adapter packages may define and maintain their own renderer payload contracts, such as Apache ECharts, Vega-Lite, Mermaid, or TanStack Table. An Application may declare support for those adapters and install the corresponding Registry entries. Console, FlowX, Teams, and future hosts may therefore render the same OMA presentation differently without changing OMA Core.

For interactive or application-specific Generative UI, an Application may additionally define a namespaced Catalog and Registry. A Catalog defines the components, properties, data bindings, and action intents that an Agent may generate; the Registry supplies the actual implementation in the host framework. json-render is an optional implementation for this layer, not a replacement for the OMA presentation contract. For example, FlowX may use `org.json-render.spec` with a FlowX-owned catalog such as `com.flowx.operations`, while Console may continue to use direct ECharts, Vega-Lite, Mermaid, or table adapters.

## Capability and lifecycle rules

The effective presentation capability for a Session is the intersection of:

```text
Agent allowlist
∩ Application supported renderers and catalogs
∩ installed adapter versions
∩ user and tenant permissions
```

The Session snapshots the resolved capabilities, catalog versions, renderer versions, and relevant policy at creation time. Updating an Agent, Application, Catalog, or Registry does not silently change an existing Session. New Sessions resolve a new snapshot.

OMA must bind `application_id` to authenticated application credentials; it must not trust a caller-supplied application identity. Catalogs and renderer manifests used for authorization must be immutable or content-addressed, versioned, tenant-scoped, and auditable. OMA must not execute arbitrary code or fetch an untrusted remote Registry at runtime. The host Application remains responsible for validating and safely rendering its local Registry implementation.

Presentation actions are not equivalent to display-only rendering. Any action that changes external state, sends data, or invokes a tool must use the OMA permission and approval model. A Catalog may declare an action intent, but it cannot bypass Agent policy, Application policy, user authorization, or approval requirements.

Every extension block must provide a safe fallback where practical. Unknown, disabled, unsupported, malformed, or incompatible extensions must degrade to fallback content or an explicit unavailable-renderer state without preventing the rest of the response from being displayed.

## Considered options

### Make json-render the OMA-wide presentation protocol

Rejected. json-render is well suited to constrained, interactive UI generation and provides useful Catalog/Registry concepts, streaming, state, and action handling. However, making it the OMA Core protocol would couple the platform to one Generative UI model and introduce framework-specific state, action, and security concerns into the Agent hosting layer. It would also make non-json-render renderers and non-web hosts less natural.

### Keep all renderers inside Console

Rejected. This would make Console the de facto presentation authority and require FlowX, Teams, and other applications to duplicate or depend on Console implementation details. It also makes renderer fixes and third-party adapter distribution less reusable.

### Keep the OMA envelope and add json-render as an optional renderer

Accepted. This preserves a stable, small cross-application seam while allowing applications that need dynamic business UI to adopt json-render or another UI runtime independently. A mixed response can contain Markdown, ECharts, a data table, and an optional json-render block without forcing every host to support every renderer.

## Consequences

Positive consequences:

- OMA remains a neutral Agent platform rather than a UI framework.
- Console and FlowX can share adapter packages while retaining independent host registries.
- Third-party payload contracts remain owned by the corresponding ecosystem or adapter publisher.
- Application-specific UI vocabulary and actions remain local to the Application that can safely implement them.
- Capability negotiation, version pinning, fallback, and audit remain centralized and consistent.
- Existing `agent.presentation` and `extension` blocks can evolve incrementally without rewriting the runtime or existing Markdown behavior.

Costs and constraints:

- OMA must maintain generic envelope and capability-validation rules.
- Each Application must implement and test its own Registry and safe fallback behavior.
- Catalog and Registry version drift must be detected before a Session starts.
- Interactive actions require an explicit security review; display-only renderers are simpler than action-capable Generative UI.
- A future `org.json-render.spec` adapter must be treated as an optional bridge, not as a reason to move json-render state or component definitions into OMA Core.

## Implementation direction

The first implementation may extend the existing Application configuration with a presentation profile rather than introducing new normalized tables immediately:

```json
{
  "presentation": {
    "renderers": [
      { "renderer": "org.apache.echarts", "version": "1.0.0" },
      { "renderer": "org.json-render.spec", "version": "1.0.0" }
    ],
    "catalogs": [
      {
        "id": "com.flowx.operations",
        "version": "1.0.0",
        "renderer": "org.json-render.spec",
        "schema_hash": "sha256:..."
      }
    ]
  }
}
```

At Session creation, OMA resolves the Agent and Application profiles, applies user and tenant policy, validates installed versions, stores the effective capability snapshot, and exposes only that snapshot to the selected Harness. The emitted presentation block may include `renderer`, `renderer_version`, and, where needed, `catalog` and `catalog_version`; the host Application uses those identifiers to select its local Registry.

This decision does not require OMA Core to define `oma.metric-cards`, `oma.data-table`, or another permanent OMA-owned visual component contract. OMA-owned semantics are limited to the envelope and governance metadata; renderer-specific payloads and application UI catalogs remain replaceable.
