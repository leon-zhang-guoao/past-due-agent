# OMA Showcase video production slate

All films use a dedicated on-premise demo OMA deployment, synthetic Open Atlas data, and a dedicated Slack demo channel. Record the underlying Session before editing any film.

## Film 02 — From Slack question to data-backed answer

- Runtime: 90 seconds
- Story: an operator asks which orders need review; the Agent resolves business entities, calls approved Open Atlas MCP tools, produces an evidence-linked answer, and posts the result into the Slack thread.
- Essential shots: original Slack request; Console Session creation; `list_entities`/`list_attributes`; `execute_eql`; Evidence Drawer; final Slack reply.
- Required claim: Open Atlas owns semantic definitions, query execution, and data access controls; OMA owns the Agent run, Session, Vault binding, and event trail.
- CTA: `Explore the business investigation`.

## Film 03 — Operate the next Agent version safely

- Runtime: 60 seconds
- Story: an existing Session on Agent v1 remains bound to its configuration after Agent v2 adds an escalation rule; a new Session begins with v2.
- Essential shots: v1 Session detail; Agent version diff; v2 publication; a new Session header; side-by-side snapshot comparison.
- Required claim: Sessions retain the configuration snapshot with which they started.
- CTA: `Compare the two Sessions`.

## Film 04 — Your MCP credential stays outside the Agent

- Runtime: 60 seconds
- Story: the Agent requests an Open Atlas MCP operation; OMA’s proxy resolves the appropriate credential and forwards the upstream request; the Agent receives only the MCP response required for the task.
- Essential shots: tool request; access-boundary animation; proxy audit event; upstream response summary; Console Vault binding.
- Required claim: this film describes the validated OMA MCP proxy path only. It must not generalize to unrelated command-based integrations.
- CTA: `Inspect the access boundary`.

## Shared delivery checklist

- 16:9 master at 1920×1080.
- 30–45 second mobile cut.
- English and Chinese voiceover scripts and SRT captions.
- Web poster frame without private data.
- Source Session ID and recording timestamp stored in the private production log.
- A reviewer verifies every statement against the captured run before publication.
