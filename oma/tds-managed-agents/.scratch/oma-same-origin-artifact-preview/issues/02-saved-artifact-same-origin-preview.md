# 02: Preview saved Artifacts on the OMA origin

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 01-session-output-same-origin-preview.md
Spec: ../spec.md

## What to build

As a workspace member, I can open a saved HTML Artifact from the Artifacts library using the same OMA-origin preview path and isolation behavior as Session outputs, so that the preview works without a separate hostname or port.

## Acceptance criteria

- [x] A user authorized to read a saved Artifact can request a preview grant, and the returned URL uses the configured public OMA origin and the same safe preview route established by ticket 01.
- [x] The saved Artifact preview serves only the immutable saved snapshot and its packaged files; source Session deletion or Sandbox destruction does not break it.
- [x] Preview behavior matches Session Outputs for entry selection, relative assets, iframe isolation, path validation, grant expiry and external-network blocking.
- [x] Users without access to the saved Artifact cannot mint or reuse its preview grant; cross-Artifact and invalid paths return no content.
- [x] Download remains available if the saved Artifact is not previewable or preview fails.
- [x] The Console library and Session detail consume the same preview URL contract, without preview-specific DNS or direct internal-port configuration.
- [x] Typed SDK preview methods return the same usable URL contract as the Node REST route, with types and documentation reflecting the actual response.

## Verification

Use the real Node REST route and typed SDK for authorization, grant creation and response semantics. Extend the Playwright flow to save a Session output, delete or remove its source execution state where feasible, then open the saved Artifact from the library and exercise packaged resources and the isolation checks from ticket 01. Verify unauthorized access, expired grants, cross-Artifact paths and download fallback. Run affected SDK, main-node and Console checks; report unrun integration checks explicitly.

REST/SDK: verify parity through SDK calls against the production-relevant Node route. Builder MCP: no tool change; saved Artifact browsing and preview are not Agent authoring or publication operations.

Impact: saved Artifact authorization/storage, the Node REST route, SDK, Console library and shared preview route are affected. Cloudflare, platform-owned Agent production, document extraction, package testing, scheduled/background work, integrations, evaluations, delegation and local runtimes are unaffected because they do not consume saved Artifact preview URLs.

## Comments

- The saved Artifact library was removed in the existing staged diff, so implementation requires restoring its durable storage, Node routes, SDK resource and Console entry points. The maintainer confirmed restoring the saved Artifact library. Restoration and the shared same-origin preview integration are in progress; existing staged/unstaged changes remain preserved.
- The implementation and agreed real-browser verification passed; detailed commands and known broader-suite failures are in [verification evidence](../evidence.md). No deployment or data migration was performed. Existing staged and unstaged changes remain unstaged and preserved.
