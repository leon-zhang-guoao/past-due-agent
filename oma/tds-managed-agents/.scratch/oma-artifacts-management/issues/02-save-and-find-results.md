# 02: Save and find a collected result

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

Save a collected single file or existing ZIP from a Session reply or Outputs. Find it in Artifacts by source Session and download it after the source Session is deleted.

## Acceptance criteria

- [x] Save creates one immutable, workspace-scoped Artifact with stable identity and source provenance. Repeated saves of identical source content resolve to the same result.
- [x] Artifacts groups results by Session name and supports search by result name, Session name or ID.
- [x] The original bytes remain downloadable after Sandbox destruction, temporary expiry and source Session deletion.
- [x] Save enforces source access. Library list and download enforce Artifact access and tenant isolation. Uncollected, expired or incomplete source data cannot create a saved result.

## Verification

Use the real Node REST and typed SDK boundary for save, retry, access, search and byte comparison after source deletion. Exercise Save and search in the Console. Record REST/SDK parity and the Builder MCP decision.

## Impact analysis

| Path | Impact |
| --- | --- |
| Console and REST/SDK | Explicit Save on reply and Outputs. The library uses saved snapshots, workspace authorization and server-side search. |
| Worker collection, local runtimes and background expiry | Save reads the verified, complete collected-output format. Worker admission, transfer and temporary expiry remain separate. Mounted local output files without a collected ID are outside this slice. |
| Scheduled runs | The save route uses the same source access policy as reading collected outputs, including the scheduled Agent owner path. |
| Platform-owned Agents, document extraction, Package testing and publication, evaluations and delegation | No change to Session creation or Agent bindings. These producers do not implicitly publish results. An explicitly collected result can be saved by an authorized reader. |
| Integrations | Paperless actions continue to use their temporary Session source and remain available in Session Outputs. |
| Historical data, resume and deletion | Older collected results retain their recorded expiry. Older Agent snapshots can have null provenance. Saved results have independent SQL and Files storage without a live Session join. |

Builder MCP decision is **no tool change**. This operation manages Session results outside the Agent configuration, validation and publishing workflows.

## REST and SDK contract

| REST | SDK | Behavior |
| --- | --- | --- |
| `POST /v1/sessions/:id/outputs/artifacts/:artifactId/save` | `artifacts.save` | Source-output read authorization. Accepts a verified complete, unexpired collected ID. Returns the same immutable snapshot for the same workspace, Session, relative path and checksum. New snapshots start private. A retry never changes owner or visibility and returns 404 if the existing snapshot is inaccessible. |
| `GET /v1/artifacts?q=&limit=&after_id=` | `artifacts.list` | Case-insensitive literal search across saved names, source Session name and ID, and saved IDs. Defaults to 50 with a range of 1–100. Applies Artifact visibility and tenant scoping before pagination. |
| `GET /v1/artifacts/:id/download` | `artifacts.download` | Returns the original bytes and attachment headers for a visible saved Artifact. Missing and inaccessible records return 404. |
| `GET/PATCH /v1/oma/access/resources/artifact/:id` | `access.artifact` and `access.updateArtifact` | Existing human workspace administrator policy governs visibility and custody. Existing workspace access behavior still governs whether the source Session output may be read. |

## Verification evidence

- Candidate `f19a4eb`. Red tests observed the missing Node/SDK capability and unavailable Console Save and search controls. The merged candidate passed 42 targeted Node tests across `sdk-artifact-library-contract.test.ts`, `sdk-node-runtime.test.ts`, `session-artifact-worker-contract.test.ts`, the Agent, Session, Package/evaluation and discovery SDK contracts, and resource-access pagination. One opt-in live SDK case skipped.
- Real Node route and SDK coverage verifies simultaneous retries, cross-generation recollection, explicit share and tenant isolation, denied source reads, incomplete and expired inputs, pagination after access filtering, literal search, and binary download after expiry. The complete isolated Node process test creates and deletes the source Session through the SDK, then searches and downloads the saved bytes.
- Console typecheck and 12 tests passed across ArtifactsList, Session Outputs and SessionDetail attachment coverage. With a local authenticated account in Chromium, opened the Session Outputs panel, saved a binary fixture, followed the saved link into the filtered library, deleted the Session through Node, reloaded the library, searched by the deleted Session ID, and compared the downloaded name and all four bytes.
- Main-node typecheck, SDK build, SDK type tests, SDK generated-type freshness and 11 SDK runtime tests passed. `git diff --check` passed.
- Neighbor resource-access boundary, route and store suites reproduced 15 pre-existing failures on integration baseline `3b5565a`. These concern probe bookkeeping, missing Vault fixture tables and a stale resource-count assertion. The new Artifact permissions SDK test passed with real resource access enforcement.
- The new tables initialize locally on Node startup. The checks used SQLite and local Files storage. PostgreSQL and S3 live services were unavailable for this run. A crash or ambiguous SQL failure can leave an unreferenced blob, while the library lists only committed snapshots. No deployment or existing-data migration was performed.

See the [review-fix verification](../evidence.md) for the follow-up regression checks.
