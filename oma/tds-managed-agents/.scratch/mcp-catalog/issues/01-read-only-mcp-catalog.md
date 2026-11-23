# 01: Browse and search the discoverable MCP Catalog

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

As a workspace user, I can open a read-only MCP Catalog, browse and search every
entry I am authorized to discover, and inspect its available business metadata
without first entering an Agent requirement. The page uses OMA's authenticated
Node API and makes the entry's built-in or registered source clear. Missing
metadata remains visibly unknown. Loading failures remain distinct from an
empty catalog or an empty search result.

## Acceptance criteria

- [x] A user can reach the independent catalog without starting Agent creation,
      browse the authorized built-in and registered entries, search visible
      metadata, and inspect an entry's details.
- [x] Discovery is not filtered by whether an entry has business metadata or
      matches a requirement. Search results are drawn from the same authorized
      scope as the full directory.
- [x] Entry source and available name, description, systems and data are shown
      accurately. Missing fields are not invented; credentials and secrets are
      never displayed.
- [x] Empty catalog, no search results, and an API/load failure have distinct
      user-visible states; a failure can be retried.
- [x] Through the real Node HTTP route, an authorized user sees allowed
      workspace entries and their own private entries. A user cannot retrieve
      another principal's private entry or another workspace's entries, even
      through direct requests or search.
- [x] API Key access follows the Key's own workspace role and visibility scope,
      independent of its creator's privileges. Include an allowed case and
      denied cases; auth-disabled local mode alone is not authorization evidence.
- [x] The Console-to-Node flow and applicable authenticated HTTP checks use
      production-relevant authorization and real directory storage. UI mocks
      may support component tests but do not replace these checks.
- [x] Existing Agent edit, Vault candidate selection, and directory
      registration/removal behavior still work. If a shared public REST
      contract changes, complete the matching typed SDK support and verification
      in this same ticket.

## Verification

Use the agreed Console-to-Node user flow as the primary seam. Exercise the
authenticated Node HTTP boundary with real principal resolution, directory
storage and production-relevant validation for workspace, private-entry and
API Key cases. Regress existing Agent and Vault consumers and the current
directory write contract. If the public REST contract changes, call the actual
Node route through the typed SDK and cover corresponding success, denial and
error cases. Record revision, scenarios, commands and results in the effort
evidence; distinguish unrun checks from passes.

## Comments

Independent of ticket 02. Implements the human discovery path; it does not add
directory write operations, credentials or live MCP health checks.

- Claimed by Codex on branch `main` (2026-10-30); implementation and verification in progress.
- Completed and reviewed on 2026-10-30; see [effort evidence](../evidence.md). Full package suites retain unrelated failures documented there.
