# 04: Restore a selected Artifact for same-Session iteration

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02: Start a branch from selected Session outputs; 03: Start a branch from a Saved Artifact
Spec: ../spec.md

## What to build

Let an operator continue the current Session from an explicitly selected prior output or Saved Artifact after the sandbox is destroyed, restoring that baseline into the next iteration's clean sandbox.

## Acceptance criteria

- [x] For a subsequent sandbox-backed Node iteration, the Console lets the operator explicitly choose a collected Session output or an authorized Saved Artifact as the workspace baseline.
- [x] A single file or ZIP project selected as the baseline is materialized into the clean sandbox workspace when the next iteration starts.
- [x] Sandbox recreation for a new iteration does not depend on the previous sandbox's filesystem.
- [x] Choosing a baseline does not truncate, rewrite, or duplicate the current Session event history; branching from an earlier response remains the way to start a new conversation path.
- [x] The selected Artifact is not modified, and newly collected results remain separate outputs.
- [x] Missing, expired, unauthorized, or unsafe inputs fail clearly instead of silently starting the iteration with an empty workspace.
- [x] Existing mid-turn crash recovery does not overwrite in-progress sandbox work with the iteration's original baseline.
- [x] Ordinary Session continuation without a selected Artifact continues to work as before.
- [x] REST behavior is exposed through matching typed SDK methods and DTOs. ACP local runtime Sessions remain explicitly unsupported with a clear 409 because their persistent daemon workspace has no safe reset operation that preserves ACP conversation state; ACP reset is deferred to a separate runtime feature. Include a changeset if this ticket changes the public SDK.

## Verification

Use the real on-prem Node REST/SDK and sandbox worker contract to destroy a Session sandbox, select a prior output or Saved Artifact, and verify its contents in the next iteration's sandbox. Cover single files, ZIP packages, authorization and invalid-input failures, preservation of the Session event history, and ordinary continuation. Add Console UI coverage for choosing a baseline. Exercise crash recovery separately to prove that in-progress work is not replaced by the original baseline.

## Comments

- Implementation contract: `PUT /v1/sessions/:id/iteration-baseline` queues an explicitly selected Session output or Saved Artifact for one clean next sandbox generation. It copies bytes into Session-scoped durable storage, leaves the event log untouched, and uses a generation baseline id marker so warm recovery preserves edited workspace state. The route requires update authorization, idle status, pinned Environment, non-ACP runtime, and an absent sandbox; the Console disables the action while running or while the sandbox exists. A failed replacement explicitly reports that the earlier queued baseline remains active.
- Scope clarification: iteration baseline support is for sandbox-backed Node Sessions. ACP local runtime Sessions use a persistent daemon-owned CWD. `SessionManager.session.start()` is idempotent for an existing ACP Session, `/bundle` is consumed before the first ACP spawn, and recovery keeps the same CWD to preserve ACP conversation state. No safe idle-only workspace reset operation exists, so the endpoint returns a clear 409 for ACP Sessions. ACP reset remains a separately scoped runtime feature; this ticket does not claim ACP support.
- Impact analysis: Console/API and public SDK are changed; the Node registry/materializer and local sandbox provisioning are changed. Session event storage is not changed. Platform-owned Agents, document extraction, Package publication/testing, scheduled/background work, integrations, evaluations, and delegation do not call this Session-only endpoint and retain existing behavior. Saved Artifact authorization reuses `NodeResourceAccess` and `NodeArtifactLibrary.readForUse`; collected outputs reuse the Session output contract. Historical Session records without pending-baseline metadata retain ordinary continuation behavior. ACP is explicitly rejected as described above. Builder MCP contract review: no change; this is an operator-only Session REST/Console operation and adds no Builder capability.
- Integrated verification on `codex/session-branching-integration` commit `59d186c`: Console picker (6 passed); Node REST/SDK and iteration policy (26 passed, 1 skipped); sandbox worker (19 passed); provider/mount boundary (10 passed); main-node, worker and Console typechecks; SDK build/type/wire checks; CLI build; `git diff --check`. Runtime policy coverage includes fresh workspace clearing and remount, one-time application, preservation of edits on warm checkpoint recovery, and consumption only after marker confirmation. ACP local-runtime limitation is recorded above and in the parent spec. No deployment or data migration was performed.
