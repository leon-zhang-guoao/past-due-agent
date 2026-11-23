# 02: Let an Agent request a predicate decision

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01
Spec: ../spec.md

## What to build

Let a Node Agent use its configured Responses-compatible deployment for an on-demand yes-or-no judgment and receive the estimated probability in its Session.

## Acceptance criteria

- [x] The built-in tool appears only when the resolved primary Model Card declares Decisions support, the runtime supports it, and the existing tool policy permits it. Another Workspace card and the auxiliary model cannot supply a substitute. A failed probe alone does not hide the tool.
- [x] Existing disable and confirmation policies apply on supported harness paths. A pending or denied confirmation sends no Decisions request.
- [x] One call sends explicitly supplied, bounded text evidence and one predicate question to the configured gateway with the resolved alias and server-side credentials. Ordinary turns send no Decisions request. Invalid input is rejected before forwarding.
- [x] The tool returns a typed predicate probability. Refusals, malformed responses, and upstream failures are usable tool outcomes that allow the Session to continue.
- [x] Calls use ordinary built-in tool events. Credentials stay out of the sandbox, arguments, results, and diagnostics. Operational diagnostics omit evidence text. The result grants no permissions or automatic actions.

## Verification

Exercise the real Node Agent Session entry point, harness, and tool policy against a deterministic gateway. Inspect the request and Session events. Cover eligible and ineligible cards, an available alternate card, confirmation and denial, invalid input, refusal, and upstream failure.

## Comments

Verified in the Default Harness through a real Node process and SDK, plus targeted harness tests. See [verification evidence](../evidence.md).
