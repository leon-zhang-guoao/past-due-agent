# Same-Origin Artifact Preview

Category: enhancement
Status: ready-for-agent

## Problem Statement

Built HTML Artifacts from Sessions and the Artifacts library open through a dedicated `preview-*` hostname. On the on-premise deployment, that hostname may not exist in enterprise DNS. The current preview URL can also redirect to an internal service port that browser clients cannot reach. Requiring every user to edit their local hosts file is not operationally viable.

## Solution

Serve built Artifact previews through a path on the existing OMA origin, following the deployment shape used by the static Showcase at `/showcase`. Users open previews through the same hostname, scheme and port they already use for OMA. OMA issues short-lived, read-only preview grants and serves the Artifact entry document and packaged assets from a dedicated path. The preview remains isolated from OMA's authenticated Console despite sharing its origin.

## User Stories

1. As a Session user, I want to open a built HTML output from the Session page, so that I can inspect it without downloading it first.
2. As a workspace member, I want to open a saved HTML Artifact from the Artifacts page, so that I can review it later.
3. As an on-premise user, I want the preview URL to use the same OMA hostname, scheme and port, so that no preview-specific DNS record is needed.
4. As an on-premise user, I want the preview to load through the existing OMA reverse proxy, so that I do not need direct browser access to an internal sandbox or service port.
5. As an operator, I want relative JavaScript, CSS, images, fonts and packaged data to load, so that a multi-file deliverable renders as intended.
6. As an operator, I want the declared HTML entry point to open, with a validated root `index.html` fallback, so that Bundles with an explicit entry and conventional Bundles both work.
7. As an operator, I want interactive scripts and packaged data requests to work within the Bundle, so that previews can demonstrate functional prototypes.
8. As an administrator, I want preview content isolated from Console cookies and authenticated pages, so that untrusted Agent-generated HTML cannot use my OMA identity.
9. As an administrator, I want previews unable to read unrelated Artifacts or call external network destinations by default, so that preview access is limited to the granted snapshot.
10. As an administrator, I want preview grants to expire and reject unsafe or cross-Artifact paths, so that copied preview URLs have bounded access.
11. As a user, I want preview failures or unsupported, unbuilt projects to leave the original download available, so that preview is an optional convenience.
12. As an operator, I want static Showcase routes and assets to continue working, so that adding the preview route does not disrupt OMA-hosted documentation.
13. As a Console user, I want the same preview behavior in Session detail and the saved Artifact library, so that I do not encounter different hosting rules in those surfaces.
14. As an SDK caller, I want existing preview grant methods to return a usable same-origin URL, so that API clients do not need a separate preview host setting.

## Implementation Decisions

- Target the on-premise `main-node` HTTP service. Follow the Showcase deployment pattern of serving content through a path on the existing service; do not introduce preview DNS, a new public listener, or direct browser access to the sandbox port.
- Keep the existing preview grant creation and Artifact authorization contract. Return an absolute URL on the deployment's configured `PUBLIC_BASE_URL`, preserving its external scheme, hostname and port. Remove the need for a separate preview-origin setting. The preview route serves only the immutable snapshot named by the grant.
- Serve a trusted wrapper document at the grant URL. It embeds the untrusted Artifact entry in an iframe with scripts enabled only as needed for the prototype and without `allow-same-origin`. The outer wrapper applies a restrictive Content Security Policy. Do not serve untrusted HTML as a normal same-origin Console document.
- Scope grant routes to GET and HEAD, bounded paths, one Artifact snapshot and a short expiration. Preserve ZIP validation, entry selection, byte limits, MIME handling and rejection of path traversal. Do not grant access to OMA APIs or arbitrary external network destinations.
- Apply security headers to both the wrapper and all Bundle resources. Same-origin browser requests may carry OMA cookies, so the preview handler must ignore credentials and never return authenticated OMA content. Verify that preview JavaScript cannot read cookies, Console pages or authenticated API responses, and cannot navigate the top-level Console page or send external requests.
- Keep the Console preview UI shared between Session outputs and the saved Artifact library. Downloads remain available when preview is unavailable.
- REST/SDK review: preview grant endpoints and response DTO remain aligned; explicitly verify whether changing the returned URL from a dedicated origin to the OMA origin requires any SDK type or documentation update. Builder MCP: no tool change, because previewing finished Session outputs does not configure, validate, publish or maintain Agents.
- Impact matrix: Console and public Node API are affected; Session artifact collection and saved Artifact storage supply the existing snapshot and authorization. Platform-owned Agents, document extraction, package publication/testing, scheduled/background work, integrations, evaluations, delegation and local runtime behavior do not consume preview URLs and are unaffected. Cloudflare parity is out of scope.
- No data migration is expected. Existing collected and saved Artifacts remain downloadable; preview grants are ephemeral and are recreated when users request a preview.

## Testing Decisions

- The primary seam is the existing real main-node + Playwright browser flow, updated to use one OMA origin. Exercise preview from both Session Outputs and the saved Artifact library with a Bundle containing relative CSS, JavaScript modules, an image and packaged JSON.
- Assert that the browser stays on the configured OMA origin and port, no preview-specific hostname or `18787` URL is emitted, the wrapper renders the Bundle, and `/showcase` still serves its static entry and assets.
- In the same browser flow, assert sandbox isolation: preview script cannot read the parent document or cookies, access Console-authenticated API content, navigate the top-level Console page, or send external requests. Confirm that the preview handler ignores any ambient authentication cookies on its capability URL and only returns files in the granted snapshot.
- Exercise expired grants, traversal, missing members, cross-Artifact paths, unsupported/unbuilt content, ZIP validation failures and download fallback through the real Node HTTP boundary. Retain unit tests only for bounded parsing details that cannot be meaningfully observed through the browser flow.
- Verify the typed SDK preview methods against the Node HTTP route and confirm response URL semantics remain accurate. Builder MCP is not changed.
- Check affected Node, Console and sandbox paths, and record unrun checks separately. No deployment or data migration is part of this spec.
- Prior art: the existing real-browser artifact preview test exercises Session and saved Artifact previews, while the Showcase is packaged by the main-node deployment image and served under `/showcase`.

## Out of Scope

- Adding or managing enterprise DNS records, wildcard domains, hosts-file instructions or certificates for preview subdomains.
- Opening a browser-accessible sandbox port, hosting arbitrary backend applications, starting application processes, building source projects, enabling external network access, or publishing public Artifact links.
- Redesigning Artifact collection, saved Artifact lifecycle, retention, authorization policy or download format beyond what preview requires.
- Cloudflare `apps/main` parity.

## Further Notes

The source spec for the broader Artifacts effort describes the superseded dedicated-origin approach. This spec replaces only that preview hosting decision; it does not reinstate or otherwise alter unrelated Artifact-management work present in the current worktree.
