# SDK synchronization evidence

Candidate: changes against `8e1413427a6461411e1d95379059e118f52ec463`;
verification was run before the delivery commit.
Scope/impact matrix and ownership: [spec](spec.md). No REST/runtime implementation
changes, data migration, deployment, package publication or push.
Builder MCP decision: **no tool change**; SDK clients consume existing APIs and
preserve server-side identity/visibility/authorization.

## Baseline and diagnosis

- Agent archive regression: SDK → real buildAgentRoutes → real AgentService with
  InMemoryAgentRepo. `archived:false` returned active AND archived. Direct
  `include_archived=false` returned active only, isolating wrong SDK query name.
  Initial test assumed omitted filter meant active-only; observation disproved
  that assumption, so default behavior remains untouched (REST defaults any).
- Thread SSE regression: SDK → buildSessionRoutes/openSse → deterministic stream
  adapter returned [] with after_seq:1/replay:false/include:chunks because SDK
  omitted Last-Event-ID/include/replay. Root tail control passed. Shared request
  builder now makes root/thread behavior equal.
- File metadata regression: SDK → buildNodeFileRoutes → real FileService returned
  `media_type`; reading the old declared `mime_type` yielded undefined. Fixed
  declaration to real FileRecord; no fabricated alias or server rewrite.
- Generated api-types freshness initially failed; canonical copies now regenerated.

Reproduction commands were the corresponding `sdk-agent-contract.test.ts`,
`sdk-session-contract.test.ts`, `sdk-discovery-contract.test.ts` suites under
`node_modules/.bin/vitest run --config apps/main-node/vitest.config.ts`.

## Passing integrated checks

| Entry point / command | Result | What it establishes |
| --- | --- | --- |
| `npm --prefix packages/sdk test` | PASS: freshness, SDK build, compile-only public consumer, 26 route-contract tests + 11 existing transport tests | Public exports and wire-facing behavior; captured HTTP alone is supplementary |
| `node_modules/.bin/tsc --noEmit -p apps/main-node/tsconfig.json` | PASS | Node source compatibility remains valid |
| `node_modules/.bin/tsc --noEmit -p packages/sdk/test/tsconfig.json` | PASS | Structured Skill inputs, _oma responses, nullable Session fields and new typed resources; invalid legacy types rejected |
| Targeted Node SDK + neighboring files/skills/MCP/authorization/Skill-version/Package suites | PASS: 202 tests / 11 files | Includes strict Skill binding services, historical snapshots/CAS, enforced resource access, schema/input rejection and legacy cases |
| `node_modules/.bin/vitest run --config apps/main-node/vitest.config.ts sdk-node-runtime.test.ts` | PASS: 1 full-process test | Actual main-node bootstrap/mounts/SQLite/blob storage, SDK File create/content/delete/403, harness list/retrieve/404 and own access |
| `node scripts/generate-sdk-wire-types.mjs --check` | PASS | Canonical api-types, trajectory and Package manifest copies current |
| Scoped `git diff --check` | PASS | Patch formatting |

The neighboring command selected `sdk-agent-contract`, `sdk-session-contract`,
`sdk-package-evals-contract`, `sdk-discovery-contract`, `files-route`, `skills-route`,
`mcp-route`, `mcp-registry`, `resource-access-boundary`, `agent-skill-version-binding`
and `agent-packages-route` test files in the Node config.

The complete process test initially hit sandbox localhost `EPERM`; it was rerun
with approved local execution. Its first runnable expectation assumed auth-disabled
self access had role owner; actual route returns role null. Corrected the test,
preserved server behavior, reran successfully. All test databases/blob directories
are temporary and cleaned; test process is terminated in afterEach.

## Acceptance scenarios

- Real Skill catalog/manifest/blob validation → SDK Agent publication resolves
  fixed version → update/CAS → SDK historical get → real SessionService creates
  Session with original concrete Skill; missing versions and invalid models fail.
- Typed confirmation/custom-tool/outcome events reach real HTTP admission and
  deterministic execution adapter; root/thread replay and strict live mode;
  idempotent create and conflict; real list/page filters; pending/trajectory;
  output capabilities and exact binary bytes/errors.
- Package immutable revision reads, repeated publication, forbidden manifest
  fields, permission errors and restricted-test workflow response + idempotency
  header. Test execution itself is a deterministic adapter, not a sandbox pass.
- Real EvalRunService/AgentService/EnvironmentService: reviewed launch context,
  launch/task create, detail versus bounded list, report, terminate, review,
  scan/rescore/cleanup/delete and 400/404/409/501 behavior. Evidence sink is an
  in-memory storage adapter; actual model/Temporal execution is not invoked.
- Enforced Node access middleware for Skill/Vault visibility and principal roles;
  registry ownership/privacy; MCP probe/matching with deterministic external
  server; historical delegation topology and repeated Vault coverage params.

## Limitations and release

No actual model calls, sandbox/ACP execution, Temporal Worker, live MCP provider,
real OAuth or production workspace was exercised. Async acceptance is not task
completion. Internal worker/projection protocols, organization/DNS/runtime admin,
OAuth callbacks and known Node 501-only functions are outside this developer
lifecycle scope. Existing Evaluation Plan templates and specialized admin resource
coverage remain separate follow-up scope; this effort does not claim universal
coverage of every REST route.

`AgentDetail` now describes REST _oma/nullability; Skill inputs use binding objects;
File metadata uses media_type. These corrections may require existing consumers
with invalid assumptions to adjust. Deprecated archived option remains an alias.
Changeset: [.changeset/sdk-rest-contract-sync.md](../../.changeset/sdk-rest-contract-sync.md).

## Review

- Standards: no hard breaches. One P3 judgement finding (hand-copied harness
  DTO drift) resolved with exact compile-time equality against canonical shared
  HarnessManifest/RegistryResponse and a canary that detects optional-field drift.
  Independent follow-up confirmed resolution and consumer tsc passes.
- Spec: no actionable findings; criteria 1–5 satisfied at the specified SDK/HTTP
  boundaries. Reviewer independently reran freshness/type checks and 26 route tests.
- Model capacity/usage interruptions affected two implementation subagents;
  root recovered their worktree changes, completed remaining code/tests and
  performed integrated verification. No unfinished subagent result is counted
  as passed execution.

All four implementation tickets meet their contract-level acceptance conditions.
Runtime verification limits above still apply; no production fix is claimed.
