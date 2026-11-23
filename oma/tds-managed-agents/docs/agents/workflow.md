# Engineering workflow in OMA

This file adapts the official Matt Pocock skills to OMA. Read the installed
skill's full instructions before applying it. Reuse its methods and templates;
project-specific contract and verification requirements still apply.

## Start or resume

Read the relevant project context, inspect Git status, and look for the existing
spec, tickets, decisions and checkpoint. State the next useful step briefly.
Reuse resolved decisions and inspect code for facts before asking the maintainer.
Preserve the user's discussion-only, planning or implementation intent.

## Routes

| Situation | Applicable route |
| --- | --- |
| Small, clear change | Establish observable acceptance; implement and verify at the affected boundary. Use TDD when it provides meaningful behavior coverage. |
| Product or design uncertainty | `grill-with-docs` with `grilling` and `domain-modeling`; use `prototype` when a runnable example resolves the question. |
| Large, unclear, multi-session effort | `wayfinder` for decisions, then a buildable spec and implementation tickets. |
| Multi-session feature with agreed direction | `to-spec` → `to-tickets` → `implement` per ticket, or `implement-spec` for the task graph. |
| Fault or performance regression | `diagnosing-bugs`: reproduce and observe before fixing, then regression-test the real boundary. |
| Incoming external request | `triage`, with a verified claim and durable brief before implementation. |
| Architecture upkeep | `improve-codebase-architecture` to survey; `codebase-design` for the selected seam. |
| Delivery | Integrated verification and Standards + Spec `code-review`; use `pr` for a requested PR and `retro` to propose evidence-backed environment improvements. |

Specs carry acceptance and testing decisions. Tickets are small end-to-end
slices with blocking edges, not a default frontend/backend/database role split.
For broad shared-contract refactors, use compatible expand/migrate/contract
steps where feasible, with explicit integrated acceptance.

## Invocation and human participation

The official plugin preserves user-only workflows, including `ask-matt`,
`grill-with-docs`, `wayfinder`, `to-spec`, `to-tickets`, `implement`,
`implement-spec`, and `retro`. Select them explicitly through the host's skill
picker/mention mechanism; exact display names depend on the client. If uncertain,
ask the user to select the next workflow. An AGENTS.md pointer does not override
`allow_implicit_invocation: false` or make one user-only workflow invoke another.
Model-invoked methods such as `tdd`, `diagnosing-bugs` and `code-review` can be
selected when applicable. Disambiguate Matt's Standards + Spec `code-review`
from the separately installed OpenAI code-review plugin: Codex reports the Matt
skill as `mattpocock-skills:code-review`. Qualified entry-point examples are in
[README.md](README.md).

This setup supplies project adaptation, not an automatic orchestrator. A future
adapter must declare how it handles these invocation boundaries and retain the
upstream provenance rather than silently modifying the official plugin.

Bring the maintainer concrete product choices, material scope changes and
unresolved acceptance questions. Honor prior answers and authorization; routine
authorized work does not need repeated confirmation. Follow the selected skill's
explicit interaction requirements. Neither a successful test nor a ticket state
grants deployment, destructive-migration or external-publication authority.

## Subagents and integration

Use fresh-context subagents for independent implementation tickets when useful,
with a separate worktree/branch per implementer and a common integration base.
Pass pointers to the spec, ticket, decisions and verification requirements.
Resolve prerequisite contracts before launching dependent work. Record ownership
before starting; respect the host's concurrency limit. Integrate completed work
before declaring dependent tickets ready. Do not discard uncommitted work when
aligning branches or cleaning up worktrees.

For review, use separate fresh-context Standards and Spec reviewers and aggregate
both reports. The integrated branch must pass applicable checks; individual
implementer reports do not establish integrated success. Worktrees and subagents
are optional for small work, and setup itself does not create them.

## Voice and continuation

Voice-directed work uses the same project context, tracker, permissions and
evidence. Record consequential spoken decisions in the spec/ticket/ADR. Clarify
uncertain names or critical instructions; do not interpret ambiguous speech as
approval. Report outcomes and choices briefly in voice and link detailed evidence.
When changing chats or hosts, pass the effort path and checkpoint; verify the
destination has repository and plugin access before continuing execution.

At a phase boundary or interruption, save a concise checkpoint per the tracker
guide. Reopen tickets when acceptance fails. Retro suggestions should cite an
observed problem and a way to verify the improvement; prefer an automated check
for repeatable mechanical errors and a focused instruction for a judgment issue.
