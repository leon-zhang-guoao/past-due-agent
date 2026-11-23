# Paperless-ngx as an OMA document resource and output destination

Category: enhancement
Status: ready-for-agent
Execution: done

Implementation is complete on `codex/paperless-resource-integration`, with integrated local acceptance recorded in [evidence.md](evidence.md). The maintainer confirmed the primary end-to-end seam and proposed an isolated local Docker Paperless instance for integration testing. Enterprise DEV/UAT, Azure AD OIDC and deployment remain separate, unrun release gates; local completion grants no deployment authority.

## Problem Statement

OMA Agents and Sessions currently receive durable documents primarily through OMA Files. The organization's Paperless-ngx instance already holds managed documents and uses Azure AD OIDC SSO, but OMA cannot treat those documents as governed runtime resources. Users must otherwise copy them into Files or arrange access outside OMA's Resource Binding and Resource Access model.

Files produced inside an external sandbox do not reliably become platform-visible binary outputs. The Node host has a Session outputs surface and a single-path file promotion route, but the external OpenSandbox/OpenShell worker reports Session outputs as unsupported. Remote binary reads currently pass whole-file base64 through command output. Returning Markdown in `agent.message` loses the original form of PDF, Word and Excel files. OMA therefore needs a reliable, authorized path from sandbox file to a short-lived OMA artifact and, when selected, to Paperless as the long-lived document destination.

This is an OMA platform resource-management feature. Dossier is already running in UAT and uses OMA SDK Agents; redesigning Dossier's parsing workflow is not the problem being solved.

## Solution

OMA offers a managed Paperless connection and a document reference that can be selected and bound to a Session. The reference identifies the Paperless instance, root document, concrete file version and original/archive variant. OMA checks both its own Resource Access and the connection's Paperless authority, obtains the needed bytes at execution time, records provenance and mounts a short-lived copy. Paperless remains the durable source; OMA does not import its entire library into Files.

OMA first completes external sandbox artifact collection. It borrows Memory synchronization's scoped directory, manifest, hash, lifecycle and explicit failure principles, while adding bounded binary transfer, integrity verification and short-lived staging. Users or an authorized runtime action can publish a complete, selected artifact to Paperless. OMA tracks the asynchronous Paperless task through a terminal result, records the resulting document ID and keeps the two systems' deletion lifecycles separate.

The existing MCP catalog provides a useful pattern for discovering a connection and constraining Agent tools. A Paperless MCP surface may expose authorized search and metadata operations after the platform resource and binary transport work. Catalog presence, Agent tool availability, credentials, Paperless document authority and a successful file transfer remain distinct states. MCP text responses are not the binary artifact channel.

## User Stories

1. As a Workspace administrator, I want to register an approved Paperless instance, so that users can select a governed document source.
2. As a Workspace administrator, I want to see the connection's API compatibility and health, so that configuration failure is visible before Sessions depend on it.
3. As a Workspace administrator, I want to bind a credential to that connection without exposing it to a sandbox, so that document access stays under platform control.
4. As a Workspace administrator, I want to restrict which Workspace principals may use the connection, so that broad Paperless authority is not silently delegated.
5. As a Workspace user, I want to find Paperless documents I am authorized to use, so that I can choose input without re-uploading it to OMA Files.
6. As a Workspace user, I want a document's title, file type, size and version to be visible before selection, so that I choose the intended input.
7. As a Workspace user, I want to choose the original or archived file explicitly, so that OMA does not silently substitute a converted PDF for an Office original.
8. As a Workspace user, I want to bind one or more selected Paperless documents to a Session, so that the Agent can read them with ordinary file tools.
9. As an SDK caller, I want typed methods to select and inspect Paperless resources, so that applications can use the feature without raw HTTP calls.
10. As a Session operator, I want the mounted path and provenance available in the Session, so that I can identify which external document was processed.
11. As a Session operator, I want a fixed source version and checksum recorded, so that a resumed Session does not silently read a different document revision.
12. As a Session operator, I want source deletion, permission loss and missing versions to produce explicit errors, so that the Agent does not proceed with an absent or substituted input.
13. As a Workspace user, I want a Paperless document to remain in Paperless after a Session ends, so that a Session's lifecycle does not delete the source.
14. As an Agent owner, I want to grant only specific Paperless search or selection tools, so that the Agent's external actions match its intended role.
15. As an Agent operator, I want connection discovery to distinguish configured, authorized and currently reachable states, so that a catalog entry is not mistaken for usable access.
16. As a Session operator, I want generated PDF, Word, Excel and other supported binary files to appear as downloadable Session outputs, so that I need not convert them to Markdown.
17. As a Session operator, I want only files from the Session's declared output area collected, so that unrelated sandbox files are not exported.
18. As a Session operator, I want file size, collection progress, complete/partial/failed state and retry information, so that I know whether an output has actually reached OMA.
19. As a Session operator, I want the collected bytes checked against their recorded hash, so that incomplete or corrupted transfers are not presented as valid files.
20. As a Session operator, I want a repeated collection to be idempotent and a changed file to be a distinct revision, so that retries do not produce ambiguous outputs.
21. As a Session operator, I want collection before ordinary sandbox teardown when possible, so that outputs are not lost with a short-lived sandbox.
22. As a Session operator, I want a forced termination to report uncollected outputs clearly, so that emergency teardown is not held indefinitely or misreported as successful delivery.
23. As an authorized user, I want to select a complete OMA output for publication to Paperless, so that only useful final documents become long-lived records.
24. As an authorized user, I want to set supported title, tags, document type and other Paperless metadata when publishing, so that the result is organized in the document system.
25. As an authorized user, I want to see Paperless processing pending, succeeded or failed, so that an accepted upload is not mistaken for an archived document.
26. As an authorized user, I want a successful publication to show its Paperless document link and version, so that I can find the durable result.
27. As an authorized user, I want a failed publication to retain a bounded retry opportunity, so that a transient Paperless outage does not require rerunning the Agent.
28. As an authorized user, I want retries to avoid accidental duplicate documents, so that an uncertain upload response does not create silent copies.
29. As a Workspace administrator, I want collection size and retention limits, so that temporary OMA storage remains bounded.
30. As a Workspace administrator, I want publication and access audits without credential or document-body leakage, so that I can trace who moved which resource.
31. As a Workspace administrator, I want OMA staging to expire independently of published Paperless documents, so that ordinary cleanup does not destroy the durable record.
32. As an API Key caller, I want access decisions based on the key's own Workspace Role and Resource Access, so that the creator's permissions are not borrowed.
33. As a maintainer, I want existing Agent versions, Session snapshots and Files/Memory bindings to continue working, so that this addition does not change historical executions.
34. As a maintainer, I want scheduled, background, evaluation, delegation and platform-owned Session creators checked against the new binding contract, so that only the Console path does not pass while internal paths fail.
35. As a Dossier maintainer, I want existing OMA SDK Session calls to remain compatible, so that the deployed parsing app does not need a business-flow rewrite to continue operating.
36. As a Session operator, I want a visible resource workspace with multi-select Paperless search, so that I can review and attach several concrete source files in one focused workflow.

## Implementation Decisions

### Product and authorization boundaries

- Session resource selection is a first-class Resources view beside Conversation and Debug. The attachment menu remains a shortcut to that view; Paperless is not nested only under the generic file-upload picker.
- Paperless results retain selection across pagination. Each selected document independently records its concrete version and original/archive variant; the review tray shows filename, media type, size and checksum before the existing checksum-bound Session resource API is called for each selection.

- The on-premise Node host, its execution plane, external sandbox worker, Console and public TypeScript SDK are the delivery target. Cloudflare parity and deployment authority are not implied.
- Reuse OMA's Workspace Principal, Workspace Entitlement, Resource Access and Resource Binding concepts. A connection's visibility is not a document permission. An Agent/Session may only use a resource after binding checks; a shared Agent must not accidentally expand Paperless document authority.
- Paperless remains the source of truth for document files and its own permissions. OMA stores a connection, resource reference, provenance and short-lived materialized bytes. It does not mirror the entire Paperless library or reinterpret Azure AD SSO as an API credential.
- The first usable connection mode is an administrator-approved Paperless identity with a deliberately limited document scope. It grants no claim of per-user Paperless ACL parity. Personal Paperless browsing requires separately implemented delegated identity and revocation; it cannot be simulated with a broad service account and prompt filtering.
- Connection credentials are resolved by OMA's trusted server-side boundary, never placed in Agent config text, Session events, sandbox environment variables or output manifests. Existing MCP Vault matching does not by itself implement general Paperless REST authentication.
- Dossier parsing, result mapping and workflow changes are excluded. Its current SDK path is an integration compatibility case.

### Input resource contract

- Define a Paperless connection as a Workspace-managed resource and a Paperless document reference as a separately authorizable resource or binding target. Record connection identity, root document ID, concrete version ID, original/archive choice, checksum, MIME, filename and size. The API must not treat a display URL as an authority-bearing reference.
- Session attachment uses the existing resource-binding and file-materialization path where feasible. A temporary OMA File may be an implementation adapter, but its lifecycle, source reference and cache expiry must be explicit; it must not become an untracked permanent copy.
- Validate the source and binding before execution. A fixed version means resume/recovery uses that version or fails; it does not silently move to the latest version. A legacy Session without a Paperless resource keeps its existing behavior.
- Agent-level connection policy may expose authorized search/metadata tools; selected document bytes reach the sandbox through the Session resource path. Search results do not themselves grant binding or download rights.

### Output and publication contract

- Complete the external Session outputs contract before Paperless publication. Reuse Memory synchronization's scoped manifest, SHA-256 comparison, lifecycle hooks and explicit failure handling; do not reuse its text-only file transfer or its delete-on-missing behavior.
- Collect from a declared Session output root, bound to tenant, Session, sandbox generation and worker lease. Reject path escape, symlinks and non-regular files; handle file replacement between enumeration and read. Configurable limits cover per-file bytes, total bytes, count, time and retries. Report an unsupported runtime honestly until the transfer and storage path work end to end.
- Transfer bytes with bounded chunks or a streaming object path, verify each completed file and atomically publish its manifest entry. Whole-file base64 in command output or a work-result text field is not the production transfer protocol. A failed or truncated file is never downloadable as complete.
- Keep collection idempotent by Session, sandbox generation, relative path and content checksum. A changed same-name file produces a distinguishable revision. Successful collection persists independently of sandbox teardown; lost sandboxes yield an explicit unrecoverable state.
- Collected outputs are short-lived OMA artifacts. Publication is a separate authorized action accepting only a complete artifact ID, never an arbitrary sandbox path or text supplied by an Agent. A policy-enabled Agent action may request publication through the same server-side authorization and artifact checks; automatic publication of every output is not the default.
- Paperless upload is asynchronous: accepted upload records its task UUID, and a success state requires a terminal task result and target document ID. Persist an idempotency record before retrying an uncertain result; inspect destination state before another upload. Distinguish creating a new document from adding a file version.
- Paperless document deletion never follows OMA Session/artifact deletion automatically. OMA staging has configurable retention and cleanup; publication keeps a durable pointer and audit metadata after staging expires.
- Preserve existing Session outputs list/download as the user-facing route where practical, adding collection and publication status without making an unprotected download endpoint. Public REST changes receive typed SDK methods and DTOs in the same change. The Builder MCP decision is **no tool change for initial runtime input/output**: this is Session resource use and artifact publication, not Agent configuration. Reassess if Agent-level Paperless connection policy or Builder configuration is added.

### MCP decision

- Borrow OMA's built-in MCP catalog separation between discoverable endpoint, Agent binding, credential and tool policy. Do not add a Paperless catalog entry until a real endpoint is deployed and its authentication and tool contract are verified.
- A later Paperless MCP facade may expose narrow search and metadata tools, and perhaps a publication request that accepts an authorized artifact ID. MCP is not the raw file-byte transport and cannot replace platform-managed input mount, collection status, retention or publication audit.

### Compatibility and impact analysis

| Path | Required impact decision |
| --- | --- |
| Console/API and SDK | Document selection, source provenance, output collection and publication status must have consistent authorization and wire contracts. |
| Platform-owned Agents and document extraction | Synthetic Session creators and requirement-document flows must be inventoried; their existing File behavior remains valid. Any new shared validation must accept all legitimate producers. |
| Package publication/testing | Agent Package resource definitions, test Sessions and SDK changes must be reviewed; SDK source changes require a changeset. |
| Scheduled/background work | Scheduled Session creation and cleanup must preserve resource binding, output collection and retention semantics if they use the new capability. |
| Integrations | MCP discovery/binding and Paperless REST authentication stay distinct. Connection outage and credential rotation have visible behavior. |
| Evaluations | Trial artifacts and cleanup are inventoried; evaluation evidence cannot claim publication from an accepted but unfinished Paperless task. |
| Delegation | Executing Agent identity and tool policy apply; a delegated Agent cannot inherit a broader Paperless search or publish capability by accident. |
| Local runtimes | Existing File and Memory flows continue; if the local runtime cannot meet the output contract, its capability is reported accurately. |
| Historical data | Missing new fields, older Agent versions, Session snapshots, resume/recovery and deletion retain their old behavior unless explicitly migrated. |

## Testing Decisions

Good tests assert observable input bytes, mounted paths, authorized API responses, downloaded output hashes, Paperless task outcomes and deletion/retention behavior. They do not assert private helper calls, mock away service validation, or accept a Markdown answer as proof of binary delivery.

- **Primary acceptance seam, confirmed by the maintainer:** public OMA SDK → real on-premise Node HTTP routes and services → external sandbox worker → isolated Paperless test instance. Exercise one selected source document through Session execution, generate binary outputs, collect them, publish one, poll Paperless to success and download original bytes for a checksum comparison. Observe the same flow in Console. External Paperless may be simulated only in deterministic local contract tests; UAT acceptance uses the actual instance.
- **Authorization negatives at the same HTTP/service seam:** wrong tenant, private connection/document resource, unrelated User Account, independently assigned API Key role, revoked credential, missing Paperless permission, unbound document ID, disallowed tool, forged artifact ID, expired artifact and cross-Session download. Preserve production-relevant service validation.
- **Runtime negatives at the external worker seam:** output path escape, symlink, non-regular file, file replacement race, unsupported worker, large file/total/count limit, interrupted transfer, dropped chunk, duplicate retry, same-name changed bytes, sandbox disappearance and destroy-before-collection. Only complete, hash-verified files become downloadable.
- **Publication negatives through the public entry point:** Paperless 401/403, 413/unsupported MIME, timeout after upload acceptance, task failure, duplicate response, destination unavailable, task visibility failure, and target permission change. Accepted upload remains pending until a terminal result, and retry cannot silently create another document.
- **Compatibility and neighboring flows:** existing Session Files, Memory read-only/read-write and CAS sync, Session outputs, scheduled/background Sessions, evaluation fixtures, delegated Agents, platform-owned document Agents, local runtime behavior, legacy snapshots and Dossier's existing SDK Session create/use pattern. Test OMA API success and invalid inputs via typed SDK methods against actual Node routes.
- Prior art includes Node Session file-mount and promotion smoke tests, Session outputs SDK tests, Session tenant-isolation/resource-access tests, and remote sandbox batch-mount tests. Broaden only where the changed contract crosses those boundaries.
- Run affected Node, execution-plane, sandbox-worker, SDK and Console tests/type checks, then an integrated external-worker and Paperless UAT scenario. Record candidate revision, exact entry point, observed result and artifact checksums. Unrun or environment-blocked checks are not passes. Deployment and data migration are separate facts and are not authorized by this spec.

## Out of Scope

- Dossier's parsing triggers, prompts, extraction schema, result writeback, human review and reprocessing workflow.
- Importing every Paperless document into OMA Files, or treating Paperless as generic storage for logs, archives of whole sandboxes, arbitrary binaries and large intermediate datasets.
- Automatic publication of every file in a sandbox, or automatic deletion of published Paperless documents with a Session.
- Assuming shared Azure AD OIDC means OMA can directly reuse a login token as Paperless REST authorization. Full per-user delegated Paperless browsing is a later identity feature unless separately specified and verified.
- Cloudflare parity, production deployment, destructive migration and Paperless instance administration.
- A general-purpose MCP marketplace or a Paperless MCP server before the platform input/output contract is working.

## Further Notes

- Source research and API caveats: [Paperless integration research](../../docs/research/paperless-ngx-integration-2026-11-01.zh-CN.md).
- Existing artifact recovery design and proposed transfer budgets: [isolated sandbox artifact plan](../../docs/zh-CN/sandbox-secret-and-artifact-implementation-plan.zh-CN.md). The proposed numeric budgets require target-runtime measurement before becoming acceptance constants.
- Domain/permission baseline: [CONTEXT](../../CONTEXT.md) and [Workspace resource access rollout](../../docs/workspace-access-rollout.md).
- Current Paperless instance version, API headers, Office conversion services, file size limits, connection identity and UAT endpoint behavior have not been measured. The implementation must verify these against the isolated UAT instance before claiming compatibility.
