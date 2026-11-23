# 04: Configure a custom Decisions API URL

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Allow a Model Card with Decisions enabled to optionally specify a full Decisions API URL for custom gateways. Use the URL for both Test Connection and Agent `decide` calls; when omitted, keep appending `/decisions` to Base URL.

## Acceptance criteria

- [x] Console shows an optional Decisions API URL field below `Supports Decisions` and persists it on the same Model Card.
- [x] The Node REST API and TypeScript SDK expose `decisions_url` for create, update, probe, and Model Card reads. Existing cards with no value retain the default route.
- [x] Stored-card edits and probes use the effective URL consistently; changing the Decisions URL resets the capability and requires explicit re-enable after save.
- [x] Runtime `decide` calls use the resolved card URL, model alias, credentials, and headers; absent override uses `<Base URL>/decisions`.
- [x] Invalid/non-HTTP(S), userinfo, fragment, and credential-like query URLs are rejected; secrets remain outside API reads, tool arguments/results, and diagnostics.
- [x] No Builder MCP tool change; its current Model Card discovery remains compatible.

## Verification

See [`../evidence.md`](../evidence.md#ticket-04-verification) for the route, API, SDK, Console, runtime, Builder MCP and migration evidence. PostgreSQL migration execution and production deployment remain unperformed.

## Comments

Impact matrix recorded in `../evidence.md` before implementation. Preserve unrelated working-tree changes.
