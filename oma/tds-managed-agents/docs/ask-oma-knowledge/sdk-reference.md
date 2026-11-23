# OMA SDK and API Reference

The public SDK models the same resources as the API: Agents, Sessions,
Environments, Files, Skills, Memory Stores, Vaults, Evaluation Plans and Runs,
Workflow Runs, Apps, and Runtimes. API clients should use the documented
resource IDs returned by create/list calls and preserve version IDs when
reviewing historical behavior.

## Session pattern

Create or select an Agent and Environment, create a Session, attach resources,
append a user message, and consume the event stream. Handle `running`, `idle`,
`rescheduled`, `terminated`, and error events explicitly. Use Interrupt for a
running turn and inspect the resulting events before retrying.

## Configuration pattern

Agent configuration should declare model, system instructions, toolsets, Skills,
MCP servers, Harness, Environment choice, and optional presentation renderers.
MCP allowlists and Vault credential references are configuration metadata; raw
secret values must never be sent in an Agent request. Publish changes explicitly
and expect a new Agent version.

## Compatibility

Clients must not assume a provider-native file MIME part is supported, a sandbox
has a particular directory, or a renderer accepts arbitrary payloads. Use the
runtime profile, attachment manifest, capability metadata, and Markdown
fallback supplied by OMA.
