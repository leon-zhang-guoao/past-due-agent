# SDK REST contract synchronization

Status: implemented and locally verified, 2026-10-30; see [evidence](evidence.md).
Baseline: `8e1413427a6461411e1d95379059e118f52ec463` plus existing uncommitted policy/research documents.
Source: [audit](../../docs/research/oma-rest-sdk-builder-parity-2026-10-30.zh-CN.md).

## Scope and acceptance

Synchronize the public TypeScript SDK with existing on-prem Node product APIs.
Use Matt diagnosing-bugs for observed regressions and Standards/Spec review for
delivery. This is an implementation brief, not an invocation of user-only Matt
planning workflows. No REST semantics, identity policy, production data, Builder
tools or deployment changes are authorized by this effort.

1. Agent inputs/outputs, filtering, historical reads and CAS match real REST;
   concrete Skill bindings pass production AgentService validation. Legacy
   `archived` SDK option is retained as a documented alias for include_archived.
2. Sessions support typed event submission, resume/replay, response DTOs,
   pending queue/trajectory/outputs reads, creation idempotency and REST filters.
3. Packages expose typed draft/revision/validate/publish/restricted-test lifecycle;
   evaluation runs expose existing public launch/read/report/control operations.
4. Files expose actual media_type and content downloads; Skills/Vault visibility
   inputs match existing routes. Developer discovery covers harnesses, MCP
   registry/probe/credential match, Agent MCP requirements and own access.
5. New public types/resources are exported, documented and covered by a changeset;
   generated types are current. SDK build/type checks and real-route regression
   tests pass; environment failures remain explicit.

Specialized admin/organization membership/DNS/runtime pairing, secret extraction,
worker protocols, OAuth browser callbacks and Node-unimplemented endpoints are
outside this developer-lifecycle scope. Existing Memory/Dreams/Schedules/Workflow
resources retain their behavior. Do not claim this effort fills every admin API.

## Test boundaries

Use the agreed repository boundary: SDK public methods → actual Node/shared Hono
HTTP route → real service with relevant validation enabled. In-memory repositories
replace storage, not service validation; external execution/providers may be
deterministic adapters. Exercise typed consumer compilation too. Fake fetch
capture alone does not establish a passing contract. For SSE use real shared
route streaming with deterministic router event adapters and bounded aborts.

## Impact matrix (before implementation)

| Path | Impact / verification |
| --- | --- |
| Console/API | Existing serializers/routes define truth; no server changes. SDK tests call those routes. Console does not import @openma/sdk. |
| Platform-owned Agents / document extraction | Services and synthetic records unchanged; preserve strict Skill binding rules. Verify real AgentService rather than weakening it for SDK. |
| Package publication/testing | New typed consumer for existing immutable revisions, publication and async restricted-test response; verify route/service and errors. |
| Scheduled/background work | No scheduler changes; Eval/Package calls may return Workflow refs, whose acceptance is distinct from completion. |
| Integrations | File and MCP discovery contracts affected; preserve auth requirements, metadata and binary responses; external MCP can be stubbed. |
| Evaluations | Add existing launch/read/control API wrappers; preserve experimental entitlement and authorization. Worker projections excluded. |
| Delegation | Agent callable configuration becomes expressible; no runtime resolution changes. Cover versions/config serialization. |
| Local runtimes | Expose _oma runtime_binding accurately; preserve /messages limitation and document message + tail usage. |
| Historical data/defaults | Nullability, concrete Skill versions, old Agent snapshots, CAS and archived alias covered; no snapshot rewrite or migration. |
| Public SDK consumers / CLI | SDK source correction may reveal previously invalid type usage; inspect consumers, preserve working method names, document necessary type corrections. CLI uses its own HTTP client. |
| Builder MCP | **No tool change**: SDK-only adapters; Builder uses its own REST adapter and deliberate service identity. Capability changes require separate product decision. |
| Cloudflare | No parity implementation or deployment; only shared route truth as wired by main-node. |

## Ownership and integration

- 01 Agent contract + shared response types: root, current checkout.
- 02 Session lifecycle: fresh agent, `sdk-session-parity` worktree.
- 03 Package/Evaluation lifecycle: fresh agent, `sdk-package-evals` worktree.
- 04 Files/Skills/Vault and developer discovery: fresh agent, `sdk-discovery-parity` worktree.

Each implementer owns distinct resource files/tests and reports required shared
exports/type edits; root integrates `index.ts`, `types.ts`, generated types,
README, changeset and test configuration. No commits/push/publication requested.
Separate fresh-context Standards and Spec reviewers inspect integrated diff.
