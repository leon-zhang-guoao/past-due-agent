# Integrated local acceptance

This is local isolated acceptance, not an enterprise DEV/UAT deployment result.
No push, deployment, existing-data migration, or enterprise Paperless write occurred.

## Full process boundary — 2026-11-03

Candidate: publication/input at `ce1eef7`; lifecycle at `9d4e80e` plus its evidence
commit `0cc495c`; recovery after restart at `aedb4ff`. The final review corrections
still require an integrated rerun.

The public TypeScript SDK called an auth-enabled production `apps/main-node/src/index.ts`
process on `127.0.0.1:18799`, with real isolated SQLite service/Resource Access state.
A separately running `apps/sandbox-worker/src/index.ts` used an environment-scoped key
and the official OpenSandbox server on `127.0.0.1:18080`, backed by Docker
`python:3.12-slim`. Paperless-ngx 3.4.1 on `127.0.0.1:18000` was the real source and
destination. Test credentials remained in private 0600 files under
`/private/tmp/oma-paperless-fullchain`, never in this repository or tool output.

- SDK connection configuration and verification returned API v10, reachable,
  document/task access and publication permission granted.
- SDK browse/detail and Session creation pinned root/version `2/2`, original
  `sample.pdf`, 593 bytes. A real remote sandbox command read SHA-256
  `f92f9f17eb3edf06e8ec1991935dee94a7f9d8ecaf49805956f06d75ca2908ba`
  and mode `0444`, matching the selected and bound version.
- Session `sess-cy7irbj0gdc5qot4` generated `result.pdf` and `metrics.bin` under
  `/sandbox/outputs`. SDK collect/download returned a complete 631-byte PDF with
  SHA-256 `dd997aa2349cac678f499594e86f0f8b3f2ad7a8c7dfcc9535148a11ddf84dd2`.
  Repeated collection reused the artifact ID. An independent Member API Key's
  collection request returned 403.
- SDK publication recorded task `6df57d6b-9dfb-4dae-8439-a4accbbca35c`, remained
  pending until Paperless success, and resolved document 8. Independent original
  download had the same 631 bytes and SHA-256. Live Chrome Console displayed the
  complete artifact, expiry/hash, successful task and Document 8 link.

## Automatic lifecycle, retention and deletion

A deterministic local Anthropic-compatible model fixture supplied a bash tool call;
the production Agent harness, Session event flow, sandbox execution and collection
were real. No external model credential or model service was used.

- Session `sess-gzduuea6nyt2klkn` completed a real Agent turn, automatically collected
  `automatic.bin`, and exposed `reason: turn-complete`, `status: complete`, 1/1 files,
  131,328 bytes, 6.561 seconds and the configured limits. SDK download SHA-256 was
  `91f86bc16210e6eab1715b5e77465cc1a906243e758bcecb884060dbe9a26fe3`.
  Live Chrome Console showed the completed bash tool, Agent response and output
  panel with count/bytes/limits/expiry/hash.
- Test configuration used a 60-second artifact TTL and a one-second sweep interval.
  After actual expiry, SDK list omitted the artifact, download returned 404, and its
  `.bin` and metadata files were physically absent. Paperless document 8 remained
  downloadable with its original hash.
- SDK deletion of the disposable automatic Session returned in 6.682 seconds.
  The work log recorded inventory/file collection completing before sandbox.destroy;
  destroy then completed. The Session returned 404 and its output staging directory
  was absent. Paperless document 8 remained unchanged.
- For restart recovery, only the isolated worker was stopped, then a real directory
  collection was observed as durably `running`. Only the test main-node process group
  was killed. On restart against the same database, the API exposed `failed` with
  `Output collection interrupted by host restart; retry with a live sandbox`.
  The worker was restored. Retry and live Console Collect all are pending below.

## Findings being corrected

Live Console Collect all initially returned 400 because its empty POST body reached
the production Resource Access JSON parser. `aeffa7b`, integrated by `aedb4ff`, makes
Console and SDK send `{}`; real HTTP/SQLite and Console regressions pass. The browser
retry after the rebuilt Console remains to be recorded.

Independent Standards review: no hard documented violations; one duplication
judgement concerning shared Paperless credential/origin validation. Independent
Spec review: actual transfer total-byte enforcement must cover growth after inventory,
and uncertain uploads without a task ID require a safe reconciliation path. A single
fresh implementer owns all three review corrections.

Enterprise Azure AD OIDC, internal-network DEV/UAT, production worker images and
enterprise permission scopes remain unrun release gates. Existing unrelated wider
suite failures are recorded in the individual tickets; they are not passes.

## Review corrections (2026-11-03)

Candidate: `codex/paperless-review-fixes`, based on `ba76515`, preserving live JSON-body fix `aeffa7b`, merged with integration `e641897` before final checks. Fixes both Spec P2 findings and the Standards Duplicated Code judgement, plus the observed restart-report timestamp defect.

- **Actual byte budget:** scan-time sizes are advisory. Collection passes the lesser of remaining total bytes and per-file limit to the server-created work item as durable `oma.output.max_bytes`. Main-node's authenticated, lease/generation-fenced transfer authority reads that trusted metadata; artifact `begin` rejects an actual snapshot size above it before staging bytes. Append/complete still enforce declared size and SHA-256 atomically. Complete actual sizes, including files grown after scan, drive the next remaining budget and report row. Previously complete artifacts are preserved. Single-file collection and legacy work without this optional metadata keep their configured artifact limit.
- **Uncertain upload recovery:** each upload attempt persists a fresh random marker plus readable original filename/extension before POST. The default document title comes from the original filename, independently of the marker. Existing typed SDK `retrievePublication` and Console's **Reconcile with Paperless** button now handle `task_id=null`: current principal, connection capability, approved origin, active Vault/static-bearer credential are rechecked. Read-only reconciliation uses the persisted trusted upload hash/marker after staging expiry; new uploads and retries still require complete unexpired bytes. A bounded v10 task scan matches `input_data.filename` exactly, then the existing terminal task and original SHA-256 verification runs. It never follows upstream pagination URLs. Missing/hidden/ambiguous tasks, incomplete scans, unavailable destination and legacy records without markers remain explicitly unresolved, without upload. Positive terminal failure permits only an explicit retry with a fresh marker; uncertain retries cannot duplicate. Optimistic row updates and atomic retry claims prevent stale polling from overwriting a newer attempt. Full upstream task payloads are neither logged nor exposed.
- **Trusted credential boundary:** document read, publication and connection management share `resolvePaperlessCredential` for deployment-approved origins, active Vaults and active origin-bound static-bearer credentials. Each caller retains its distinct principal and read/publication capability gates.
- **Stable crash report:** the first read recovering persisted `running` after restart atomically saves its terminal report. Later reads retain the first `finished_at` and `observed_ms` rather than deriving growing durations.

### Impact and compatibility

| Path | Impact / exclusion |
| --- | --- |
| Console / REST / SDK | Existing publication retrieve route now reconciles a missing task UUID; wire DTOs/statuses/paths/authorization are unchanged. Typed `sessions.outputs.retrievePublication` already represents the complete contract; SDK method docs/README clarify unresolved/no-retry semantics and a patch changeset is included. Console exposes reconciliation even without a UUID. |
| External worker / storage / manual, turn-complete, teardown | All directory collection callers share actual remaining-byte accounting and trusted work metadata; rejection occurs at the real HTTP transfer/storage boundary. Recovery report persistence affects the same lifecycle callers. Legacy and single-file work omit the optional metadata safely. |
| Platform-owned Agents / extraction / Agent versions / snapshots | No configuration, Session creation, source input, extraction, concrete Skill or historical Agent snapshot contract changed. Only already-produced Session outputs and explicit operator publication are affected. |
| Packages / evaluations / delegation / scheduled work | No automatic publication authority or new runtime tool added. Their output-directory collection uses the same bounded lifecycle service when applicable. SDK is documented and receives a changeset; no package publication performed. |
| Builder MCP | **No tool change.** These are Session operation/output recovery actions, outside Builder's Agent configuration/publication responsibility. Existing read-only Paperless MCP search keeps its gates; shared credential resolution is covered by read/connection/publication tests. |
| Integrations / local runtimes | Server-side Paperless only; no credential reaches a sandbox. Mounted local outputs are unchanged. Node internal worker metadata/transfer additions are not public REST/SDK fields and do not require public worker SDK methods. |
| Existing data / expiry / deletion | Compatible nullable `upload_filename` schema expansion occurs in `ensureSchema`; repeated startup is idempotent. Existing uncertain marker-less rows stay unresolved for operator investigation. Existing known tasks still reconcile. Artifact expiry and Session deletion remain authoritative; published Paperless originals are not deleted. No enterprise deployment or data migration performed; local fixture databases exercised the schema expansion. |
| Cloudflare | Excluded by the agreed main-node scope. |

### Regression and verification evidence

- Before the byte fix, the new real artifact-store regression observed **6 collected bytes under a 4-byte total limit** after both 1-byte scan entries grew to 3 bytes. Afterward it reports 3 bytes/one complete artifact and rejects the next snapshot before storage. The worker contract test additionally crosses SDK/Node routes and the actual external-worker chunk HTTP boundary, grows a file after inventory beyond the remaining budget, observes failure and confirms prior complete bytes remain downloadable.
- Before recovery, the SDK → Node Session route → real SQLite publication regression retained the original uncertainty forever and failed its expected unresolved/recovery behavior. Afterward it covers absent, unrelated and ambiguous destination tasks; a positive exact marker match reaches success with original hash verification and no POST; positive failed-task recovery permits explicit retry and checks a fresh marker. It also covers marker-less historical records refusing retry, credential revocation, default readable title, version/upload negatives and repeated schema initialization.
- Crash-report regression with the persistence line removed failed because disk still contained `running`; with the correction the persisted terminal report and subsequent reads are identical.
- Focused integrated Node command: `node_modules/.bin/vitest run --config apps/main-node/vitest.config.ts apps/main-node/test/sdk-session-contract.test.ts apps/main-node/test/session-artifact-worker-contract.test.ts apps/main-node/test/node-output-collections.test.ts apps/main-node/test/paperless-connections-route.test.ts apps/main-node/test/paperless-document.test.ts`: **25 passed, 2 optional live skipped** (5 files). A sandboxed attempt was environment-blocked at the local listener and stopped; the authorized local-network rerun passed.
- Live lost-response fault injection: `OMA_TEST_REAL_PAPERLESS=1 OMA_TEST_LOST_PAPERLESS_RESPONSE=1 node_modules/.bin/vitest run --config apps/main-node/vitest.config.ts apps/main-node/test/sdk-session-contract.test.ts -t 'collects from official OpenSandbox'`: **1 passed, 13 filtered/skipped**, 7.53s. SDK calls crossed a real authenticated Node fixture HTTP listener; official OpenSandbox collected actual output bytes; isolated Paperless 3.4.1 accepted the POST before the wrapper discarded its response. Publication first returned `reconciling` with null task ID, then actual v10 task discovery recovered it, verified terminal success and downloaded original SHA-256, with **exactly one POST**. This confirms the new destination-reconciliation boundary; it does not replace the full main-process Resource Access/browser acceptance above.
- Console `Panels.test.tsx`: **4 passed**, including a visible reconciliation action for `task_id=null` and recovery to the target document link. Main-node and Console typechecks passed. Execution-plane **22 tests passed** and its typecheck passed.
- SDK `npm test`: **passed** generated wire freshness, SDK build, type tests, 31 contract tests (1 optional live skipped), and 11 built-package tests. The pnpm wrapper refused the existing temporary shared `node_modules` symlink, so commands used the existing local binaries/npm without changing dependencies. That symlink is not committed.
- Official upstream source: [API v10 task serializer](https://github.com/paperless-ngx/paperless-ngx/blob/main/src/documents/serialisers.py) exposes `input_data` and `result_data`; the v9 compatibility serializer explicitly maps `task_file_name` to `input_data.filename`. We use v10 actual filename matching and live-verified task JSON; no checksum filter is guessed. [Official API documentation](https://docs.paperless-ngx.com/api/) returned HTTP403 to the documentation fetch, so source and the isolated v10 server were used for verification.
- No push, deployment, enterprise publication or existing production data migration occurred. Isolated live acceptance created one additional test document. Full monorepo suites were not rerun; prior unrelated baseline failures remain recorded above.

### Completion verification — 2026-11-03

The continuation merger reproduced missing SDK root exports for `PublishSessionArtifactInput` and `SessionArtifactPublication` with a failing public consumer typecheck, then exported both. Consumer coverage now assigns actual publish/retrieve return values to the public result type and rejects unsupported version mode. SDK `npm test` passed generated freshness, build, consumer types, 31 contract tests (1 optional live skipped), and 11 built-package tests. Node and Console typechecks passed, Console panel tests passed 4/4, and the authorized local-network focused Node rerun passed 25 tests (2 optional live skipped). The sandbox-restricted listener run was interrupted and is not counted as a pass.

A final retention regression reproduced unknown-task reconciliation remaining unresolved after the real artifact sweeper removed staging. Read-only reconciliation now retains the original upload row's trusted unique marker and SHA authority independently of staging retention; positive destination task discovery still verifies original bytes and current connection/principal authority. The same SDK→Node→SQLite scenario passed after correction, confirms no additional POST, and rejects an explicit upload retry with expired bytes (409). New upload authority and existing known-task behavior are unchanged.

An accidental repository-root `npm test` invocation was blocked before test startup by sandbox write permission for the shared `node_modules/.vite-temp`; no full-root pass is claimed. The scoped SDK and Node checks above are the relevant verification.

## Final integrated acceptance and closure — 2026-11-03

Code candidate: `2479c90305432a1321b36d6e272d2af5a03cc2f1`, implementation correction
`b52054b`. The merger reran the focused five Node files on the actual integration
checkout: **25 passed, 2 optional live skipped**. SDK full checks, 31 contracts
(one optional live skipped), 11 built-package consumers, four Console panel tests,
Node/Console typechecks and diff checks passed. Both independent reviewers confirmed
their findings closed at this candidate: Standards had no hard violation and its
one duplication judgement is resolved; Spec's two P2 findings are resolved. Their
confirmation was source/regression inspection, not an additional runtime test run.

Parent-led production-process evidence closes the remaining local gates:

- After a real host crash and worker restoration, the rebuilt live Chrome Console
  showed the explicit interrupted failure and **Retry all**. The actual browser
  action then completed attempt 2, **2/2 files**, 131,704 bytes in about **9.5 seconds**.
  This reran the previously failing empty-body operation through the real production
  Resource Access middleware; it no longer returns 400.
- A fresh Agent Session `sess-obq5ft9dzbob3l3t` generated and automatically collected
  a valid PDF. Live Console publication moved from pending to succeeded, task
  `72a2697d-b0fd-446a-9bb3-9d93faf0b0f1`, document **9**. Independent original download
  was **636 bytes**, SHA-256
  `1418799b4825a64a436ba1bdd7be317de43ab6fcdfc267606995f3f69031d3cd`.
- Active-teardown deadline test used a new live sandbox, stopped only its disposable
  worker, started a directory collection and deleted the Session while it was active.
  The actual main-node returned in **10,027 ms**; the collection caller received
  `failed` / `teardown collection time limit exceeded`. The worker was restored
  automatically. Earlier attempts had already-expired/offline preconditions and
  returned immediate missing/unsupported failures; they were not counted as deadline
  passes. One attempt was not executed because the automatic approval service hit a
  usage limit; the subsequent normal approval succeeded.
- The full main-node and separate worker were restarted on **2479c903**, preserving
  the existing isolated databases and older publication records. Schema expansion
  and startup succeeded. A fresh SDK-created Session `sess-04mxzsf7mqazaq3r` bound the
  real Paperless source, ran the production Agent harness with the local deterministic
  model fixture, and automatically collected **2/2 files, 131,964 bytes in 9.795 seconds**.
  SDK downloaded the 131,328-byte binary with its expected hash and the **636-byte PDF**
  with SHA-256 `f0f9d25a38affe83fc5a4ca15c527fd72dabfac7fc6e75c3401f0acf164e8c02`.
  SDK publication reached task `314c8069-2803-4838-a84a-c20ad4aa14ed`, document **11**,
  terminal success. Independent original download matched, and omitted title became
  `final`, independent of the transport marker.

The seven implementation tickets and parent spec are complete for the agreed
isolated local boundary. The final local Console production build is included in
the completion checks. Configuration and current limits are documented in
[the runbook](../../docs/paperless-integration.md).

Enterprise network access, Azure AD OIDC SSO, the enterprise Paperless identity/ACL
scope, DEV/UAT deployment and production image/network configuration remain unrun
release gates. There was no push, PR, enterprise deployment or production data
migration. Baseline wider-suite failures remain the documented environment-work
active-key expectation, Console credential `public_headers` expectation and worker
config fixture missing `OMA_WORKER_NAME`; an unchanged sandbox test double also
blocks the broader `typecheck:node`. These are not claimed as passing checks.
