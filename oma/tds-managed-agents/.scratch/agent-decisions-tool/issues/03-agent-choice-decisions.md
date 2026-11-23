# 03: Let an Agent select among options with Decisions

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02
Spec: ../spec.md

## What to build

Let an Agent submit one choice question with its own options and use the typed answer in the same Session flow as a predicate decision.

## Acceptance criteria

- [x] One tool call accepts explicit text evidence, one choice question, and a bounded set of validated options. Invalid options and multiple questions are rejected before an upstream request.
- [x] The result exposes the selected option, option probabilities, and confidence as distinct values. Invalid upstream answers, refusals, and failures follow the existing tool outcome behavior.
- [x] Both question types work through the same card binding and tool policies. A typed answer applies no threshold, grants no permission, and triggers no action.
- [x] Integrated evidence covers applicable resumed, delegated, scheduled, background, and evaluation Sessions, and checks neighboring platform-owned, document extraction, Agent Package, integration, and runtime paths. Record exclusions and reasons.
- [x] Record deterministic gateway results and any authorized live LiteLLM-to-Azure verification separately. State explicitly if the live check could not run.

## Verification

Exercise both question types through the Node Agent Session entry point. Verify choice results, invalid options, and upstream failure outcomes. Check representative shared callers, existing Model Card SDK flows, and affected package type checks. Use synthetic evidence for any authorized live gateway check.

## Comments

Verified with a real Node process and deterministic gateway. See [verification evidence](../evidence.md) for neighboring paths and live gateway availability.
