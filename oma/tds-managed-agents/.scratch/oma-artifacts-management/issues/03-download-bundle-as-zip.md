# 03: Collect and download a Bundle as ZIP

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 02-save-and-find-results
Spec: ../spec.md

## What to build

Collect an explicitly selected directory or member list as one finished result. Save it in Artifacts and download its members together.

## Acceptance criteria

- [x] The Session and library show a complete Bundle as one result with a ZIP download. Relative member paths survive packaging.
- [x] An already declared ZIP can be downloaded directly. Single files continue to download in their original format.
- [x] A Bundle records its validated member list and optional HTML entry. Missing, unsafe, oversized or incomplete inputs cannot publish a partial Bundle.

## Verification

Exercise declaration, collection, save and download through the real Node runtime and typed SDK. Extract the result and compare paths and bytes. Include invalid member paths and partial transfer cases, and check the Console shows one result. Record REST/SDK parity and Builder MCP impact.

## Comments

Use the spec-approved seams: the Session/Artifacts Node HTTP routes through the
SDK and the actual sandbox worker transfer, plus the Console result views.
This traces the declaration from the Agent tool to an immutable ZIP snapshot.

| Path | Expected impact |
|---|---|
| Console, Node REST, SDK | One declared Bundle, one collected result, and additive manifest on Session and saved Artifact responses. Existing save, download, access, expiry and pagination rules still apply. |
| Worker, scheduled and background work | Use one collection admission and lease-fenced ZIP transfer. Background and end-of-turn output-directory discovery must omit declared members. Pending actions and manual policy defer transfer. |
| Agent versions, snapshots and recovery | The existing tool and policy apply. Persist declarations by turn and sandbox generation for continuation. Old rows have no Bundle manifest. |
| Platform-owned Agents, document extraction and evaluations | Existing eval and internal Ask OMA exclusion applies. Existing single-file delivery is compatible. |
| Package testing and delegation | No new entry point. A worker-backed Session with the declaration tool enabled uses the same delivery boundary. |
| Integrations and local runtimes | Paperless and mounted or synchronized outputs retain their single-file paths. Bundle collection requires the opted-in external worker capability. |

Builder MCP decision: no tool change. Bundle declaration is an execution tool
for delivering Session results. The public list, save and download operations
remain operator workflows.

### Verification evidence

On the ticket 03 candidate based on integration commit 40d95d8, 4 Node tests
passed across the real HTTP/SDK worker contract, DeepAgents declaration, and
Artifact library suites. The worker contract verifies the ZIP bytes and paths,
manifest persistence, saving and downloading, legacy ZIP byte preservation, and
failure for missing, linked, unsafe, and over-limit members. The 6 worker
collection tests and 8 Console output/library tests passed. Node, Worker,
Console, and SDK typechecks, SDK wire type freshness, and diff checks passed.

The existing Session outputs list/collect/download and Artifact save/list/download
API and SDK methods now carry additive Bundle metadata. Older single-file output
rows have no manifest. Generated Bundles use attachment ZIP downloads.
No live remote provider or PostgreSQL check was run. No deployment or data
migration was performed.

See the [review-fix verification](../evidence.md) for the follow-up regression checks.
