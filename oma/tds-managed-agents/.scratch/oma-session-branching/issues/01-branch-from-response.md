# 01: Branch a Session from a completed response

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None (can start immediately)
Spec: ../spec.md

## What to build

Let an operator create and open a new Session Branch from a completed response, carrying the source conversation through that response while keeping the original Session independent.

## Acceptance criteria

- [x] The Console lets an authorized operator select a completed response as the branch point and create a branch without requiring an Artifact input.
- [x] The new Session contains the complete source event history through the selected response, including user messages, assistant responses, tool calls, and tool results; later source events are excluded.
- [x] The branch uses the source Session's concrete Agent version and Environment snapshot, regardless of later configuration changes.
- [x] Source and branch histories remain independent; creating or continuing a branch does not mutate the source.
- [x] The branch records its source Session and response, and the Console provides navigation between the source point and its child branches.
- [x] The branch opens for review and accepts a subsequent user message.
- [x] Ordinary Session creation and legacy Sessions without branch metadata continue to work.
- [x] REST behavior is exposed through matching typed SDK methods and DTOs. Record the Builder MCP assessment as no tool change; include a changeset if this ticket changes the public SDK.

## Verification

Use the real on-prem Node REST route through the typed SDK to create a branch and verify the exact event prefix, pinned snapshots, source immutability, and branch provenance. Add Console UI coverage for selecting a response, creating the branch, and navigating between source and branch. Exercise normal Session creation and a representative legacy Session through production-relevant validation.

## Comments

- Claimed by Codex on `codex/session-branching-01`. REST/SDK mapping: `POST /v1/sessions/:id/branches` creates a branch from `response_seq`; `GET /v1/sessions/:id/branches` lists readable child branches, optionally filtered by response sequence. Matching typed SDK methods are `sessions.createBranch()` and `sessions.branches()`.
- Builder MCP: **no tool change**. Branching is an Operator collaboration action, outside Builder configuration, validation, publication, and maintenance.
- Impact: source event rows are read only; branch snapshots retain the source's concrete Agent and Environment; ordinary create remains unchanged; Node local runtime branches use the existing initialization hook. Cloudflare parity, artifact materialization, schedules, document extraction, packages, evaluations, and delegation are outside this ticket's behavior.
- Integrated verification on `codex/session-branching-integration` commit `59d186c`: the SDK-to-Hono route test verifies the exact event prefix, pinned snapshots, source immutability, and a follow-up user message on the branch. A separate regression test verifies a completion barrier beyond 1,000 events. Console tests verify response selection and both navigation directions; main-node and Console typechecks, SDK build/type/wire checks, and `git diff --check` passed. No deployment or migration was performed.
- Builder MCP: **no tool change**. This Operator collaboration workflow does not configure, validate, publish, or maintain Agents.
