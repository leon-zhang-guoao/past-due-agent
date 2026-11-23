# 01: Configure and verify Decisions on a Model Card

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Let Workspace Admins declare and verify Decisions support on a Responses-compatible Model Card in the Console and through the TypeScript SDK.

## Acceptance criteria

- [x] Authorized callers can read and write the capability through the Console and the typed Model Card REST and SDK contracts. Legacy cards and creates with the field omitted default to disabled. Unauthorized writes and attempts to enable the capability for another provider are rejected.
- [x] Changing the effective provider, upstream model, or Base URL clears the capability and requires subsequent explicit enablement. API key rotation alone preserves it.
- [x] Creating an enabled card or using Test Connection reports Responses and Decisions probe results separately. The Decisions probe uses the configured deployment alias and a synthetic predicate, and validates the typed answer.
- [x] A failed probe allows the card to be saved and leaves its declared capability intact. Disabled cards keep their existing probe behavior.
- [x] Generated SDK types and the SDK changeset reflect the contract. Builder MCP retains its existing tool surface, with compatibility checked for the relevant configuration and discovery flows.

## Verification

Exercise Model Card CRUD and probes through the SDK against real Node routes with storage and authorization enabled. Substitute the upstream gateway at HTTP and cover Console create, edit, and Test Connection. Run affected type checks and generated-type freshness checks.

## Comments

Codex implemented the ticket on the current branch. See [verification evidence](../evidence.md) for passing checks and remaining verification.
