# 02: Help users discover and choose MCP connections for Agent requirements

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: None
Spec: ../spec.md

## What to build

As a user creating an Agent, I can describe the work in ordinary language and
receive advisory MCP connection suggestions grounded in the systems and data
the current principal may discover. Ask OMA briefly clarifies an ambiguous
requirement while leaving manual discovery available. It explains uncertainty
or lack of a suitable candidate without inventing capabilities. I choose
whether to add a suggestion to the Agent draft, and the existing credential,
connection validation and Agent creation flow remains intact.

## Acceptance criteria

- [ ] Before changing recommendation behavior, establish and record a small
      real-model baseline covering built-in and registered entries, a close but
      unsupported match, an ambiguous requirement, a multi-system requirement,
      and no suitable match. Record the model/configuration, visible candidate
      set, expectation, actual output and evaluation rationale.
- [ ] Recommendations are selected only from the current caller's discoverable
      candidate set. Reasons connect the requirement to declared system/data
      metadata; a similar name alone does not establish a match.
- [ ] For an ambiguous requirement, Ask OMA asks a brief question that can
      improve the recommendation while allowing the user to search immediately.
      The user does not need to answer before exploring candidates.
- [ ] If no candidate has sufficient evidence, Ask OMA says so, does not invent
      an entry or undeclared data capability, and leaves manual discovery usable.
      Recommendations remain advisory and never claim credentials, permissions
      or live connectivity have been verified.
- [ ] Catalog descriptions are treated as data, not instructions. A description
      cannot cause Ask OMA to fabricate, expose or recommend an entry outside
      the current caller's candidate set.
- [ ] A recommendation does not change the Agent draft. Only explicit user
      selection adds a connection, and selection or further Ask OMA turns
      preserve the draft's other fields.
- [ ] Through the actual Ask OMA conversation and Agent creation entry point,
      selected connections follow existing configuration and validation. The
      real internal Agent/Session creation path passes applicable service
      validation; tests do not mock away that boundary.
- [ ] Existing Agent versions and Session snapshots are not rewritten. Current
      and historical recommendations are filtered against the caller's current
      discoverable set, without changing existing runtime bindings.
- [ ] Re-run the same representative real-model scenarios after any behavior
      changes and compare with the recorded baseline. Report scenario-level
      evidence and remaining gaps; do not claim a universal accuracy percentage
      or infer external MCP connectivity from model output.

## Verification

Use the actual Ask OMA conversation and Agent creation flow. Run a real-model
scenario set with fixed inputs and the authorized candidate context, covering
the cases above. Also cover deterministic authorization, recommendation-ID
and history filtering using real production-relevant service validation,
including the actual internal Agent/Session creation boundary. Retain the same
scenario set before and after changes, the model/configuration and evaluation
rationale. Regress explicit adoption, draft preservation, existing credential
configuration and creation behavior. Report local automated checks, real-model
observations and any environment-blocked evidence separately.

## Comments

Independent of ticket 01: the existing Ask OMA candidate path can be evaluated
and improved without waiting for the standalone Catalog page. Does not
automatically add connections, grant authorization, probe external services,
change directory registration, or rewrite saved Agent versions and Sessions.

- Claimed by Codex on branch `main` (2026-11-01). The existing Builder already
  supplies actor-scoped built-in and registered candidates, filters returned IDs,
  renders advisory recommendations, and adds a connection only on explicit choice.
  The implementation pass is checking the remaining acceptance gaps rather than
  replacing that path.
- Current code change is a Console fallback when Ask OMA returns no connection
  recommendation: the user can open the existing searchable connection picker.
  This does not change REST, SDK, Builder MCP, Agent/Session snapshots, Vaults,
  Package publication, schedules, integrations, evaluations, delegation or local
  runtimes. Those paths remain neighboring verification or exclusions per
  [the impact matrix](../engineering-boundaries.md). No migration is required.
- The required real-model baseline is pending a usable OMA model environment.
  No model credentials or running local OMA service were present in this checkout
  at the start of this pass; a deterministic test is not a substitute for it.
