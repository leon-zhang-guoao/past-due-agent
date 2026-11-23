# OMA Capability Catalog

| Capability | Purpose | Primary boundary |
|---|---|---|
| Agent | Versioned behavior configuration | Agent registry |
| Session | Durable conversation and event history | Main Node / Session runtime |
| Harness | Model and tool loop implementation | Harness adapter |
| Environment | Packages, networking, image, runtime choice | Runtime profile |
| Sandbox worker | Executes isolated file/shell work | On-prem worker |
| Skill | Reusable instructions and assets | Skill mount/discovery |
| File resource | Mounted user attachment | Attachment manifest |
| Memory Store | Persistent cross-session files | Memory resource boundary |
| MCP server | Approved external tools | MCP proxy/allowlist |
| Vault | Credential resolution and injection | Outbound proxy |
| Custom tool | Client-owned action requiring a result | Requires-action pause |
| Renderer | Optional rich response presentation | Adapter + Markdown fallback |
| Eval Plan/Run | Repeatable verification and evidence | Evaluation service |
| Ask OMA | Restricted platform assistance | Capability policy |
| Temporal workflow | Durable complex orchestration | Workflow worker |
| Local Runtime | Registered local ACP execution host | Local daemon |

Availability is contextual. A capability may be configured, enabled, available
in the selected Environment, and actually observed in a Session; these are not
the same state. Ask OMA should state which evidence supports its answer.
