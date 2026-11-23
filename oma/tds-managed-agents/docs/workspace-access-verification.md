# Workspace access refactor — local verification

Date: 2026-09-06. Initial clean revision: `401046d`. Scope: Node host, Console,
shared authorization/store adapters, TypeScript SDK, and migration documentation.

## Results

| Check | Result |
| --- | --- |
| Node runnable regression set | 50 files passed, 476 tests passed; 4 files / 9 tests skipped by existing suite conditions |
| Complete Console suite | 24 files, 120 tests passed |
| SDK visibility/multipart regression | 3 tests passed |
| Node, Console, SDK TypeScript checks | All passed |
| Console production build | Passed; existing large-chunk and mixed static/dynamic import warnings remain |
| Git whitespace/error check | Passed |

The Node result is **not a claim that the complete Node suite passed**. The full
suite was attempted, and failures were classified before running the runnable set.
The focused resource-access suites are included in the counts above, not additional
tests to be added to that total. Console tests use jsdom/MSW; no visual browser or
real SSO acceptance is claimed. Native production SQLite, PostgreSQL and real
sandbox end-to-end behavior still require TEST-environment acceptance.

## Full-suite limitations

Eleven existing Node test files were explicitly excluded from the final runnable set:

- `crash-recovery`, `eval-deployment-snapshot`, `dreams-route`,
  `promote-sandbox-file`: process startup/readiness could not complete locally.
  The Unix-style `.bin/tsx` invocation produces ENOENT on this Windows checkout.
- `cap-resolver`, `install-bridge`, `membership-user-directory`, `ownership-schema`,
  `webhook-subscriptions-route`, `workspace-backup`: the installed `better-sqlite3`
  dependency has no loadable native bindings. These tests do not establish runtime
  correctness until the environment is repaired and they are rerun.
- `node-session-router-ask-oma`: its unchanged fake exposes `appendAsync`, whereas
  the unchanged router calls `appendWithResult`; the test fails before exercising
  this permission change.

The Skills route creator regression seen in the full run was fixed, not excluded:
explicit API-key actors take priority, while trusted legacy user-only route contexts
retain creator attribution. Full Skills route tests pass. Typecheck blockers found
in existing code were also corrected narrowly: response/AbortSignal typings,
duplicate EvalTrial field, typed comparison accumulator, and empty array reset for
webhook filter state. No dependencies or lockfile changes were needed.

New persistence/boundary tests execute actual SQLite statements via Node's built-in
SQLite, including the production SqlClient adapter shape. Pagination tests exercise
SQL adapters and PostgreSQL query generation; that is not a live PostgreSQL test.
Probe-route boundary tests prove authorization precedes dispatch; real management,
Memory binding and Skill routes are included where needed.

## Standards review

The independent reviewer found one correctness violation: lazy discovery accepted
blank creator IDs that explicit migration rejected. Both now use one creator
interpretation function, with regression coverage. Frontend migration-state checks
were aligned with the pure policy's fail-closed behavior. Final focused verification
reported no remaining concrete blocker.

Three maintainability heuristics remain follow-up considerations, not security
findings: duplication between UI affordances and pure policy, two API-key role
management entry points, and broad JSON shapes at the HTTP adapter. The server
remains authoritative and tested; avoiding a new generalized permission framework
keeps this iteration within the fixed-role design.

## Spec/security review

Four independently found P1 paths were fixed and regression-tested:

1. Memory binding now authorizes the exact `store_id` persisted by the endpoint.
2. Nested message/event File references, rubric files and mount-file IDs are checked
   before persistence or execution, under both public aliases.
3. Historical idempotency replays derive ownership from the business resource;
   the replaying caller cannot acquire another principal's Session through migration.
4. Enabled experimental aggregate APIs require admin/owner in enforce, closing
   indirect primary-resource reads/deletes through tenant-wide internal services.

Final focused independent verification reported no remaining P1 blocker. Additional
coverage protects first-owner idempotency, cross-tenant scoping, query-before-LIMIT
pagination, key revocation/downgrade, read_write Memory bindings, malformed migration
owners, immutable built-in Skills, legacy ownership transfer, and local auth-disabled
compatibility. Raw proxy request bodies remain unconsumed by unrelated access checks.

## Operational gate

No production deployment, production data migration, key rotation or enforcement
switch was performed. Follow [the rollout runbook](workspace-access-rollout.md):
backup/restore rehearsal, inventory, explicit ownership/key-role review, shadow
observation, then a pilot workspace's enforce switch and real integration validation.
Approval for production must wait for that evidence and the blocked test rerun.
