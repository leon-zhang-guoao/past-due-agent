# Ticket 01 impact and verification

## Ticket 04 impact before implementation

| Path | Impact |
|---|---|
| Console, Node REST and SDK | Add an optional URL on the existing Model Card contract; synchronize create/update/probe/read schemas and generated wire types. Preserve default endpoint behavior for omitted values. |
| Model Card persistence and internal writers | Add a nullable column with legacy NULL semantics. Shared service/repository and both Node SQL backends need matching schema/migrations. Changes to provider/model/Base URL/Decisions URL should clear the support flag; key rotation remains unaffected. |
| Agent Session runtime, delegation, schedules, background/evaluation | The registered `decide` callback must resolve the URL from the same primary card; resumed and shared Default Harness sessions should inherit it through model resolution. No Agent/Session snapshot migration is needed. |
| Builder MCP | No tool change. Existing discovery returns a subset/projection and does not configure Decision calls; retain its existing shape and check its tests. |
| Ask OMA, document extraction, Package publication/testing, integrations, external runtimes | No change to their registration or model selection. Platform-owned Agents and external runtimes do not receive the Node Default Harness `decide` callback. Ensure shared Model Card serializers remain backward compatible. |
| Database deployments | Additive nullable field, NULL means default `<Base URL>/decisions`; migration required before deploying updated server. Keep the schema declarations/migrations aligned for SQLite, PostgreSQL, and the shared D1 schema even though runtime feature work targets on-prem Node. |

## Ticket 04 verification

Candidate: current working tree based on `20b21a6`. The full-URL override is stored on the existing Model Card; omission remains NULL and resolves to `<Base URL>/decisions`. Changing `decisions_url` clears `supports_decisions`. Custom URLs must use HTTP(S), omit userinfo/fragments, and omit credential-like query keys (including `api_key` and `code`).

Impact review: the Node REST/SDK create, update, retrieve and both probe entry points use the field. The Console sends the same URL for create/save/Test Connection. The Default Harness resolves it from the exact Model Card already used for Responses; the configured model alias, key and custom headers remain the same. Existing card rows migrate to NULL and keep the default route; Agent/Session snapshots need no migration because the callback is resolved server-side per Agent model binding. The Decisions tool still receives only explicit tool input. No Builder MCP tool change: its Model Card read is a subset projection and it does not administer Model Cards or execute Agent decisions. The CLI's existing `oma models create` does not expose Decisions enablement, so the feature does not add a partial CLI path.

The D1 migration is schema compatibility only: `createCfModelCardService` and Node both use the same `SqlModelCardRepo`, which now reads and writes this column. The D1 column keeps that shared repository valid; no Cloudflare route/runtime behavior was added. SQLite, PostgreSQL, and D1 receive nullable additive migrations.

| Check | Result |
|---|---|
| Node Model Card + decide tests (`decisions-tool.test.ts`, `sdk-discovery-contract.test.ts`) | 25 passed. Includes create/read/update/probe through Model Card SDK routes and real service/storage, default route, custom route, connection-change reset, invalid schemes, and credential query rejection. |
| Node Default Harness runtime (`sdk-node-runtime.test.ts`) | 1 passed. Real Node process + SDK + temporary SQLite; custom Decisions URL was used by probe and subsequent Agent calls against a deterministic local gateway. |
| Console resource mutation test | 14 passed. Covers enabling, custom URL field, create, Test Connection, and save payload. |
| Builder MCP service test | 6 passed. Existing Model Card subset discovery/tool surface remains compatible. |
| Node and Console type checks | Passed. |
| SDK wire-type freshness and SDK type contract | Passed. SDK changeset added. |
| `git diff --check` | Passed. |
| `model-cards-responses.test.ts` | Started but did not complete during this run; not counted as a pass. The focused Model Card SDK and runtime tests above cover the changed Decisions paths. |
| PostgreSQL migration execution / live company Gateway / production | Not run. No deployment or production database migration occurred. |

Standards and Spec reviews found and resolved two issues before closeout: the API reference page was reverted because it describes the Cloudflare API surface, and credential-like query parameters are rejected so the configured URL cannot expose tokens through card reads. Final re-review found no remaining issue.

| Path | Impact before implementation |
|---|---|
| Console, Node REST and SDK | Add a capability to the existing Model Card contract and a separate advisory probe result. Keep existing authorization and generation probe semantics. |
| Model Card persistence and internal writers | Shared service and repository own the capability invariant. Existing cards and writes that omit the flag retain their previous behavior. SQLite and PostgreSQL require additive migrations. The shared D1 reader requires a compatibility migration. |
| Builder MCP | No tool change. Its Model Card discovery reads a subset of the existing list payload. Verify existing discovery and configuration contracts. |
| Agent Sessions, platform-owned Agents and document extraction | Existing model selection and generation ignore the capability in ticket 01. No Session snapshot or Agent version rewrite. |
| Package publication/testing, evaluation, scheduled and background work, delegation, integrations and local runtimes | Existing Model Card consumers keep the same model and credentials. Runtime tool availability belongs to later tickets. Recovery, archive and deletion semantics remain unchanged. |

## Ticket 01 verification

Candidate based on 024a8f7. The SDK exercises the real Node routes, authorization middleware and SQLite repository. The test inserts a row with the old schema before applying the additive migration.

| Check | Result |
|---|---|
| Node SDK discovery and model-card probe suites | 17 passed, including legacy defaults, denied writes, connection changes, key rotation, probe independence and malformed predicate answers. |
| Console resource mutation suite | 14 passed, including card creation, independent probe feedback, stored-key testing and connection edits. |
| Node and Console type checks | Passed. |
| SDK suite | Passed, including generated-type freshness, build and type checks. One existing contract test was skipped. |
| Builder MCP service suite | 6 passed. Model Card discovery continues to expose its existing projection. Full suite had two HTTP tests blocked by loopback listen EPERM. |
| Full Node suite | 819 passed, 33 failed, 15 skipped. Includes loopback restrictions and failures in other feature paths. See the full run for individual failures. |
| Full Console suite | Earlier run had four failures outside this ticket and one new test failure. The new test was corrected and passes in the targeted suite. |
| PostgreSQL migration and live LiteLLM-to-Azure | Unverified. The PostgreSQL migration reconciles the old model column and preserves legacy labels. No live deployment or database migration was performed. |

Standards and Spec reviews identified effective URL comparison, probe flag inheritance, PostgreSQL schema drift, SDK nullability, and coverage gaps. The candidate addresses these findings in code, documentation and targeted tests. Live PostgreSQL verification remains open.

Ticket 01 closeout verified migration 0014 against PostgreSQL 16 in a disposable, network-isolated container. Applying the real baseline and migration preserved the legacy label, backfilled the alias, left legacy Decisions disabled, and accepted an enabled insert without a legacy label. The container was removed. The live LiteLLM check is optional in the spec and remains unrun because no authorized endpoint and credentials were available. Prior full-suite failures remain recorded above.

## Ticket 02 impact before implementation

The Node in-process Default Harness gains a conditional built-in tool. Normal and resumed turns use the primary model resolution result, and confirmation reconstructs the tool through the existing Node policy path. No data or snapshot migration is required. Existing cards default to disabled. Platform-owned agents, other harnesses, delegated thread adapters and external runtimes receive no Decisions callback in this slice. Scheduled, evaluation and Package sessions using the same Default Harness may receive it when an eligible user Agent and card are resolved. Console's existing tool policy editor exposes the override. The Model Card REST/SDK and Builder MCP contracts from 01 are unchanged.

## Ticket 02 verification

Candidate based on 717b5bb. The real Node SDK process test passed against a loopback Responses and Decisions gateway. It verified persisted events, no alternate-card fallback, no request while pending or denied, one request after approval, and rejection after the card's deployment changed. The Default Harness tests covered disable policy, bounded input, refusal, malformed responses, upstream failure, continued generation and credential/evidence handling. The targeted Node set passed 22 tests and the Session Runtime suite passed 43. Node and Console type checks passed.

The full Node run with loopback access reported 833 passed, 23 failed and 15 skipped. The failing cases are also in the previously recorded ticket 01 failure list, including recovery, evaluation snapshots, installations and resource access. The actual LiteLLM-to-Azure deployment was not exercised.

Standards and Spec reviews led to shared probe transport, explicit result types, cancellation forwarding, separate model timing, preservation of custom tools named decide, matching gateway authorization, approval connection binding, and a real Node process test. Default Harness is the supported runtime for this slice. Restricted Agent Package tests are explicitly excluded to preserve their existing restrictions.

## Ticket 03 impact before implementation

Choice extends the existing Node Default Harness tool and shared Decisions transport. Both question types use the same resolved card, approval binding, permissions, and Session events. Existing predicate calls retain their input shape. Console tool help changes, while Model Card REST/SDK, Builder MCP, storage, Agent versions, and Session snapshots need no contract changes. Resumed turns use existing confirmation. Scheduled, evaluation and other background sessions using the eligible Node Default Harness inherit the tool. Delegated threads, external runtimes, platform-owned Ask OMA and document Agents, and restricted Agent Package tests retain the existing registration exclusions. Integrations do not participate in the Decisions request or authorize its output.

## Ticket 03 verification

Candidate based on 95f0c83. The actual Node process and SDK exercise both question types through the existing Model Card binding and approval flow. They verify the advertised object schema, exact choice options on the wire, distinct selected option, probabilities and confidence, and that the tool result reaches the resumed Responses request. Duplicate input options produce no gateway request. A malformed gateway response returns a tool error. Tests also cover predicate compatibility, refusal, HTTP failures, invalid options and non-normalized probabilities. OMA accepts 2–20 distinct string options, with optional descriptions, and allows up to 0.01 rounding error in the returned probability sum.

- Final Node SDK, Decisions tool, and Model Card targeted tests: 29 passed. Node and Console type checks passed.
- Neighboring route and service checks: 60 passed, 1 skipped. They cover delegated threads, scheduled and background notification paths, evaluation sandbox binding and SDK flows, platform-owned Ask OMA, document extraction/building, Agent Package routes, integration tests and external runtime routing. These checks exercise the neighboring boundaries; they do not send a choice request from every caller. Eligible scheduled/background/evaluation turns share the same Default Harness registration as the verified Node Session. Restricted Package tests, platform-owned Agents, delegated threads and external runtimes are excluded by their existing tool registration boundaries. The real Session confirmation test covers resumption.
- Full Node run: 839 passed, 23 failed, 15 skipped. Its failing cases match the ticket 02 full-suite failures. The final targeted run also includes the additional malformed-distribution assertion.
- Live LiteLLM-to-Azure verification did not run. No authorized live endpoint or credentials were available. No deployment or migration was performed.

Standards and Spec reviews led to an object-root tool schema and stronger Node boundary checks for invalid input, malformed upstream results, complete typed answers and continued generation.
