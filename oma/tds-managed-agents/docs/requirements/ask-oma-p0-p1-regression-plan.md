# Ask OMA P0/P1 regression plan

Status: draft verification plan; not an Evaluation Plan revision and not published.

Scope: platform-owned Ask OMA `ask_oma.read` only. It intentionally excludes
P2 Temporal execution, P3 knowledge-package expansion, and P4
design/test/publish workflows.

## Coverage matrix

| Coverage target | Case | Automatic evidence | Human verification |
| --- | --- | --- | --- |
| `ask_oma.intent_fails_closed` | `p0-unconfigured-routing` | `selection_required` with `policy_unconfigured`; no target analysis is executed | The panel presents only the authorized choices for the page |
| `ask_oma.intent_policy_is_admin_owned` | `p0-org-routing-policy` | Organization API accepts a valid `0..1` threshold only for super-admins | The Organization page explains that no magic default is supplied |
| `ask_oma.intent_audit_is_non_sensitive` | `p0-routing-observability` | Server log operation `ask_oma.read.intent_routed` includes confidence, candidates, route and policy source | Log contains neither the question nor resource contents |
| `ask_oma.selection_is_actionable` | `p0-selection-ui` | Console test asserts selection panel takes precedence over generic suggestions | Selecting a candidate resubmits the same question with `selected_intent` |
| `ask_oma.session_diagnose_is_resource_bound` | `p1-session-diagnose` | Existing Session route returns only `explain`/`diagnose` candidates after Session access control | A denied user cannot inspect the Session through Ask OMA |
| `ask_oma.eval_evaluate_compare_are_resource_bound` | `p1-eval-read` | Existing Eval/compare routes validate runs before classifying and restrict candidate sets | A user sees only the current Eval/selected-run context |
| `ask_oma.agent_inspect_is_sanitized` | `p1-agent-inspection` | Unit test proves direct tokens, stdio env values, and metadata are absent from inspection evidence | Agent Detail answer distinguishes configuration fact, recommendation, and unknown runtime state |
| `ask_oma.history_is_private` | `p1-private-history` | Service tests filter by creator and record Agent inspection as an internal Ask OMA entry | Ask OMA sessions do not appear on normal Sessions list; history opens only for creator |
| `ask_oma.internal_session_is_executable` | `p1-internal-session-execution` | Router test verifies inspection sessions execute inline in async deployments | Agent inspection completes without an arbitrary queue delay |
| `ask_oma.failure_is_actionable` | `p1-internal-session-failure` | Service test maps `session.error` to a typed Ask OMA failure | The panel shows a retryable failure message, not `internal_error` |

## Controlled verification cases

### p0-unconfigured-routing

1. Leave **Organization → Ask OMA intent routing** disabled.
2. In a Session Detail, open Ask OMA and ask a custom question that could mean
   either platform explanation or Session diagnosis, for example: “Why did this
   session stop without an answer?”
3. Expected: the response is a bounded choice between **Explain OMA** and
   **Diagnose this Session**, not an automatic diagnosis and not generic
   suggestion cards.
4. Choose **Diagnose this Session**. Expected: a normal diagnostic response is
   returned using only that Session's evidence.

### p0-org-routing-policy

1. Sign in as an organization super-admin.
2. Open **Organization → Ask OMA intent routing**.
3. Verify that automatic routing is off until explicitly enabled; a threshold
   is required to enable it and must be between 0 and 1.
4. Save a deliberately reviewed threshold. Do not copy a value from this plan;
   calibrate against the deployment's observed confidence/fallback distribution.
5. Repeat the custom Session question. Inspect the structured server log
   described below. A fallback remains correct whenever the model is below the
   configured threshold or requests clarification.

### p0-routing-observability

For each classified question, inspect the main-node log record with
`op=ask_oma.read.intent_routed`.

Required fields: `policy_source`, `low_confidence_threshold`,
`candidate_intents`, `proposed_intent`, `proposed_confidence`,
`needs_clarification`, `route_kind`, and either `selection_reason` or
`resolved_intent`.

Prohibited fields: the user question, Session events, Agent prompt, file
contents, tokens, Vault IDs, and credentials.

### p1-agent-inspection

1. Use an Agent whose MCP configuration contains a credential and/or stdio
   environment values.
2. Open Agent Detail → **Ask OMA** and ask: “What integrations and response
   renderers are configured, and what cannot be verified from this page?”
3. Expected: the inspector can discuss names, types, URLs, allowed tools and
   renderer configuration, but does not reveal authorization values, stdio
   env values, arbitrary metadata, or runtime reachability claims.
4. Open **Ask OMA History**. Expected: an **Agent configuration inspection**
   entry linked to the Agent; the entry is not visible on normal Sessions.

### p1-internal-session-execution-and-failure

1. Use an async main-node deployment (`executeInline=false` for ordinary
   sessions) and repeat an Agent inspection.
2. Expected: the private Ask OMA inspection session starts immediately; it is
   not left waiting solely for an environment worker queue.
3. If the private session emits `session.error`, the API returns a typed,
   retryable error such as `ask_oma_session_failed`, including the safe error
   message. It must not return a generic `internal_error`.
4. The default response window is 120 seconds for reasoning-model turns. Set
   `OMA_ASK_OMA_RESPONSE_WAIT_MS` only when deployment measurements justify a
   different bounded value. A true timeout returns
   `ask_oma_response_timeout`; the private session remains available in Ask
   OMA History if it later completes.

### p1-diagnostic-answer-quality

1. Trigger a Session diagnosis with several events and possible causes.
2. Expected: the answer begins with **What matters**, then shows at most three
   evidence items, one likely cause, up to three next actions, and one caveat.
3. It must not repeat the same evidence in multiple sections or bury the next
   action beneath a long hypotheses list.

## Current automated evidence

- Main Node: Ask OMA policy, intent routing, intent service, sanitized Agent
  evidence, private history, and Organization routing route tests.
- Console: the selection fallback takes precedence over generic suggestions.
- Console production build: validates the Agent Detail and Organization UI
  integration.

## Out of scope / next stage

- Durable Temporal execution of long-running Ask OMA work (P2).
- Broader reviewed documentation/Skill ingestion (P3).
- Builder design, test creation, validation and publish contracts (P4).
