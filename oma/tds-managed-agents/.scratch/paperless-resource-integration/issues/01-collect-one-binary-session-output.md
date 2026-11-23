# 01: Collect one binary Session output from an external sandbox

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

A Session operator can request collection of one regular file from the Session's declared output area in an external sandbox, then see and download the complete binary output through OMA. The result is a short-lived, authorized OMA artifact. This narrow slice establishes the transfer and storage contract that later collection and Paperless publication use.

## Acceptance criteria

- [x] A file written by a real external sandbox worker is collected through the Node Session entry point and is listed and downloadable in Console and through a typed SDK method; downloaded bytes match the sandbox file's SHA-256.
- [x] The artifact records Session, tenant, sandbox generation, relative path, size, checksum and a visible collection status. A retry of the same file/content is idempotent; different bytes under the same name remain distinguishable.
- [x] Collection is restricted to the authorized Session output root. Cross-tenant or cross-Session access, path escape, symlinks, non-regular files and unauthorized collection/download are rejected.
- [x] Transfer is bounded and does not place the whole binary in command stdout, a text work result, an Agent message or a JSON/base64 API body. Oversized, interrupted or corrupted transfers do not appear as complete downloadable outputs.
- [x] Existing supported Session outputs, Files, Memory and historical Session behavior remain valid; unsupported external workers report their capability accurately until the verified path is available.
- [x] The public REST and SDK contracts match at the real Node HTTP boundary, with typed methods, authorization/error cases, required SDK changeset and a recorded Builder MCP impact decision.

## Verification

Use the agreed highest seam: SDK → real Node HTTP/service validation → real external worker; verify binary round trips and rejection cases with an isolated runtime. Exercise Console against the same API. Record candidate revision, checksums, size-limit behavior, type checks and affected test results. Existing Session promotion, output, tenant-isolation and remote worker tests are regression precedents; a unit-only pass is insufficient.

## Comments

- 2026-11-02: Claimed by ticket-01 agent on `codex/paperless-artifact-01` at integration base `0edf952`.

### Impact and compatibility (candidate: `codex/paperless-artifact-01`)

| Path | Decision |
| --- | --- |
| Console, Node REST, SDK | Add an explicit one-file collect action, additive `artifacts` list field, binary artifact download, status/checksum display and typed SDK methods. Existing output `data` and filename download remain. |
| Platform-owned Agents and document extraction | No Session creation, snapshot, File resource, or extraction contract changes. These callers keep their existing Session behavior. |
| Package publication/testing | SDK source changes carry `.changeset/clean-binary-outputs.md`; Package test Sessions do not collect automatically. |
| Scheduled/background work | Existing scheduling, worker lease and cleanup paths are unchanged; only an authorized Session operator initiates collection. Session deletion cascades through the existing Node outputs adapter. |
| Integrations and Paperless | No Paperless API or MCP transport is added in this ticket. Collected OMA artifacts are inputs to later explicit publication work. |
| Evaluations and delegation | No automatic artifact collection or publication. Delegated Agents inherit no new tool; Session authorization and tenant scope govern the new route. |
| Local runtimes and historical data | Local mounted outputs keep their existing list/download contract. Legacy Sessions require no migration or new field. External workers remain `unsupported` unless an OpenShell worker explicitly verifies Python 3 and opts in. Missing or lost live sandbox returns an error rather than claiming successful collection. |

REST/SDK map: `POST /v1/sessions/:id/outputs/collect` ↔ `oma.sessions.outputs.collect(id, { relative_path })`; additive `GET /outputs.artifacts` ↔ `outputs.list(id).artifacts`; `GET /outputs/artifacts/:artifactId` ↔ `outputs.downloadArtifact(id, artifactId)` returning a binary `Response`. Invalid paths return 400; unauthorized mutation 403; absent Session/artifact 404; unsupported runtime 409/501; size limit 413; transfer failure 502. Existing SDK output calls retain their shape. **Builder MCP decision: no tool change**; collection is a Session runtime/operator action, not Agent configuration or Builder publication. Reassess only if Builder gains an explicit Session execution task.

### Verification evidence

- Candidate branch: `codex/paperless-artifact-01` from `0edf952`; no push, deployment, data migration or external publication.
- Primary local contract: `OMA_TEST_DOCKER_OUTPUTS=1 vitest ... session-artifact-worker-contract.test.ts sdk-session-contract.test.ts` passed 11/11. The SDK called real Hono Session routes and services; the actual `OpenShellSessionRunner` transferred raw chunks over authenticated worker HTTP routes into the Node artifact store. A temporary Docker container supplied the isolated filesystem through a test provider adapter. Fixed bytes `00 ff 2a 0a` downloaded with SHA-256 `f23e2d13036d3970e6c634723e8cbe8fa5e21ec59880ff42f1bc9101eb34788e`. Same-content retry reused the artifact ID; changed bytes produced a new ID. Path escape, symlink, oversize, wrong tenant, unauthorized collect, stale worker lease, interrupted and corrupted transfer cases were rejected or remained unlisted.
- Worker bounded-read test: 131,073 bytes crossed multiple 64 KiB reads with SHA-256 `dd84db969f4ff2abb79c8c2fbc06e8d8e02c46d6481c958e057f7ad7a24c58a7`. A failed or partial transfer has no complete metadata entry. Store publication is atomic after complete hash verification.
- Targeted regressions: 7 Node test files/51 tests passed; the real SQLite resource-access boundary passed 140/140 tests including new private Session artifact read and independent API Key collection cases; 4 sandbox-worker files/19 tests passed; execution-plane 4 files/22 tests passed; new Console panel test passed. SDK build, SDK type test, generated wire-type check and 11 built-package tests passed. Main-node, sandbox-worker, execution-plane, SDK and Console source typechecks passed; `git diff --check` passed.
- Wider checks with unrelated failures: main-node `environment-work-repo.test.ts` expects NUL-separated active keys but receives truncated `tenant-1`; `promote-sandbox-file.test.ts` creates `env_local_runtime` and gets `Environment not found`; sandbox-worker `config.test.ts` omits required `OMA_WORKER_NAME`; Console `credential-update.test.ts` expects no `public_headers` but receives `[]`; sandbox package typecheck has a pre-existing test fake missing `SandboxExecutor` methods. These checks were run and are not counted as passes.
- The prior OpenShell Docker contract used a test provider adapter. The OpenSandbox completion below now covers the real external-worker process and official server. Enterprise DEV/UAT remains a separate, unrun deployment gate; parent-spec Paperless UAT also remains pending.
- Operational bounds: 64 KiB raw HTTP chunks, default 32 MiB per file, ten-minute collection timeout and 24-hour read/list expiry. OpenShell collection requires `OMA_SESSION_OUTPUT_COLLECTION=1` after verifying Python 3 in the sandbox image; a changed worker capability fingerprint may need an authorized runtime-binding reset. Physical cleanup of expired staging files and directory-wide count/total budgets belong to ticket 02.

### OpenSandbox completion evidence (2026-11-02)

- Candidate: `codex/paperless-artifact-opensandbox` based on integration `cdc2b08`; local end-to-end run before commit. No push, deployment, data migration or external publication.
- Highest local seam: public TypeScript SDK → auth-enabled main-node process and real SQLite service validation on `127.0.0.1:18795` → separately running sandbox-worker process → official OpenSandbox server on `127.0.0.1:18080` → Docker `python:3.12-slim` sandbox. The worker used `OPENSANDBOX_USE_SERVER_PROXY=false` and opted in with `OMA_SESSION_OUTPUT_COLLECTION=1` after Python 3 verification. Temporary stack and logs were isolated under `/private/tmp/oma-artifact-01-lm16215f`; keys stayed in environment/temporary files and were not committed.
- The sandbox wrote a deterministic 131,073-byte binary file. `oma.sessions.outputs.collect`, list and download returned a complete artifact with Session/tenant/sandbox generation/path/size/checksum metadata. Downloaded SHA-256 was `dd84db969f4ff2abb79c8c2fbc06e8d8e02c46d6481c958e057f7ad7a24c58a7`, matching the independently calculated sandbox-content digest. Same-content retry reused its artifact ID. A live Chrome Console Session outputs panel listed that artifact and downloaded 131,073 bytes with the identical digest.
- Real HTTP authorization/rejection cases: independent Member API Key collection returned 403; invalid key returned 401; cross-Session artifact download returned 404; `../small.bin` returned 400; symlink `link.bin` returned 502; 131,074-byte output against a 131,073-byte limit returned 413. No failed artifact was listed. The prior Node contract checks cross-tenant access, stale worker lease, changed bytes under the same name, corrupted/interrupted transfer and atomic publication; the new OpenSandbox runner test checks authenticated chunk headers, raw byte body, completion report and interruption without a completion call. The shared no-follow snapshot code rejects non-regular files and replacement races.
- Verification: sandbox-worker focused six files/42 tests passed; sandbox-worker, main-node, execution-plane and Console typechecks passed; Node Session artifact and SDK HTTP contract two files/11 tests passed; Console outputs panel 1/1 passed; SDK build, type test and generated wire-type check passed; `git diff --check` passed. Full sandbox-worker suite: 55 passed, one unrelated existing `config.test.ts` fixture fails because it omits required `OMA_WORKER_NAME`; this is not counted as a pass.
- Compatibility/impact: OpenShell continues using the same bounded collector; OpenSandbox defaults to `unsupported` unless opted in. No Session create/snapshot, File, Memory, Package, schedule, background, evaluation, delegation, document extraction, integration, retention or deletion contract changed. Existing local mounted outputs and historical Sessions require no migration. REST/SDK mapping and changeset are the already-shipped ticket-01 contract above; this completion changes only the worker implementation and capability report, so no additional SDK change or changeset is needed. Builder MCP: **no tool change**, because Session output collection is an operator/runtime action rather than Agent configuration.

