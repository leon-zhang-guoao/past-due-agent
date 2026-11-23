# OMA Artifacts Management v1

Category: enhancement
Status: ready-for-agent

## Problem Statement

A user can lose access to an Agent's finished output if the Sandbox is destroyed before they collect it. Starting Collect also does not guarantee protection from both idle cleanup paths. Collected Session outputs expire and disappear with the source Session. A web deliverable may span HTML, JavaScript, CSS, SVG, images, data and other assets, but users want one preview and one download.

## Solution

Keep Artifacts as a small OMA module. Protect active collection, let users save finished outputs into an independent workspace library, and offer preview and download from a single result card. Keep the library grouped by source Session and searchable by name or ID.

## User Stories

1. As an operator, I want Collect to finish when idle cleanup is due, so that my file can still be downloaded.
2. As an operator, I want Collect all to stay protected between files, so that a batch can finish within its collection limits.
3. As an operator, I want to see whether collection succeeded, failed or timed out, so that I know whether a result is available.
4. As an administrator, I want idle Sandbox cleanup to resume after collection ends, so that unused environments are reclaimed.
5. As an administrator, I want newly collected Session outputs to default to 72 hours and honor the deployment override, so that I can set the download window.
6. As an operator, I want to save a result from the Session reply or Outputs, so that I can find it after leaving the conversation.
7. As an operator, I want a saved result to survive source Session deletion and Sandbox destruction, so that I can reuse it later.
8. As an operator, I want repeated saves of the same output to find the existing result, so that retrying does not create duplicates.
9. As a workspace member, I want results grouped by source Session name and searchable by name or ID, so that I can find the right result quickly.
10. As a workspace member, I want access to saved results to follow workspace permissions, so that I only see results I am allowed to use.
11. As an operator, I want to download a single file in its original format, so that it works in my normal tools.
12. As an operator, I want a multi-file result shown as one Bundle, so that I do not have to collect its assets separately.
13. As an operator, I want a Bundle ZIP to preserve paths and reuse an already delivered ZIP when applicable, so that the download is usable and avoids duplicate wrapping.
14. As an operator, I want to preview HTML in the right-side Session panel or from the library, so that I can inspect a deliverable before downloading it.
15. As an operator, I want preview to load the Bundle's assets in isolation, so that interactive content works without access to my Console session.
16. As a future App publisher, I want a stable Artifact ID and identifiable content snapshot, so that a publication can refer to the exact delivered version.

## Implementation Decisions

- Target the on-premise Node execution path. Apply the same idle protection to the local timer and background reconciliation. Scope it to the same tenant, Session and Sandbox generation. Make collection admission and idle destroy coordination race safe, including queued work, directory inventory, transfers and gaps between files. Release protection after success, failure, cancellation or timeout. Preserve bounded explicit teardown and distinguish provider loss from ordinary idle cleanup.
- Temporary Session outputs use the existing configurable expiry, with a 72-hour default for new results. Keep recorded expiry for existing outputs. The existing transfer, limits, checksum and retention mechanisms remain the source of truth.
- A saved Artifact is an independent, workspace-scoped OMA resource. Reuse Files blob storage and existing resource authorization, with provenance snapshots for source Session name and ID, source Agent and version when available, and creation time. Authorize the source read at save time and use the saved Artifact's access policy thereafter. Preserve source provenance after deletion without requiring a join to the live Session.
- Use explicit selection through Save to Artifacts or an explicit Agent declaration of Bundle membership. Session Files and automatic output discovery alone do not add entries to the saved library. Save is idempotent for the same source content and does not expose an incomplete result. Saved content is an immutable snapshot with its own retention lifecycle.
- A single file downloads in its original format. A Bundle records its relative member paths and optional HTML entry point. Accept a bounded explicit directory or file list. Reuse a declared ZIP for download when already supplied. If the ZIP is used for preview, validate its entries and require an unambiguous, validated HTML entry. Enforce file and byte limits and reject unsafe paths and symlinks.
- Serve built browser deliverables through the existing OMA HTTP service on a dedicated preview origin, using URLs like `https://preview.example.com/p/<preview-id>/index.html`. Open the preview on the right of Session detail and reuse it from the library. Prefer the declared HTML entry and fall back to a validated root `index.html`. A short-lived preview grant allows read access only to the authorized Artifact snapshot and its members. Serve relative assets with their content types. Keep Console credentials and origin privileges out of preview, and block external network access by default.
- Support browser-side interactivity and requests for packaged data. A deployment without a configured preview origin, a deliverable that requires a build or backend, or a failed preview still offers the download. The HTML entry filename does not trigger an application process.
- Expose new public behavior through the Node REST API and typed SDK together, including ownership, pagination, errors and compatibility. Builder MCP needs no tool change for this module because these actions manage Session results rather than Agent authoring or publication.
- Preserve stable Artifact IDs, immutable content and entry metadata for future App Share and Workbench Publish. Those features can add authorization and publication records pointing to the saved snapshot.

## Testing Decisions

- Use the existing real Node HTTP and worker contract through the SDK for collection, cleanup races, recorded expiry and failure cases. Run collection just before idle cleanup, exercise queued and running jobs, verify a multi-file batch across gaps and confirm cleanup after terminal states. Cover both cleanup paths and persisted work across process restart. Use controlled timing and replace only external dependencies needed for determinism.
- Use the same Node REST and SDK boundary for save, access, listing and download after deleting the source Session. Cover explicit authorization, tenant isolation, idempotent retry and preservation after temporary expiry.
- Use a Console browser flow for Save to Artifacts, grouping and search, and preview of a real fixture with relative CSS, JS modules, images, packaged JSON and nested assets. Verify explicit and default entry resolution, ZIP structure, and expired, cross-Artifact and unsafe path rejection at the real service boundary. Verify preview cannot access Console credentials and that download remains available when preview is unavailable.
- For implementation tickets, review Console/API, platform-owned Agents, document extraction, package testing, scheduled and background work, integrations, evaluations, delegation, local runtimes and historical snapshots. Record representative affected paths and exclusions per ticket.

## Out of Scope

App Share, App Publish, Workbench hosting, App Studio, public links, direct uploads into the library, arbitrary server-side execution, implicit capture of the entire Sandbox, additional idle grace for outputs whose collection has not started, and Cloudflare parity.

## Further Notes

Paperless remains a document archive integration. Saved Artifacts cover finished Agent deliverables, including interactive results. Prior art includes the Session artifact worker contract, Session SDK contract, idle Sandbox monitoring and the existing Console output flows.
