# 01: Preview Session outputs on the OMA origin

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: None
Spec: ../spec.md

## What to build

As a Session user, I can open a built HTML output from Session Outputs using the OMA hostname, scheme and port I already use. The preview loads packaged assets and scripts while keeping the untrusted document isolated from the authenticated Console.

## Acceptance criteria

- [x] The preview grant returned for a readable, unexpired Session output points to a path on the configured public OMA origin, preserving its external scheme, hostname and port; it does not require a preview DNS record or direct access to an internal port.
- [x] The Session Outputs preview opens the declared HTML entry, or a validated root `index.html`, and loads relative CSS, JavaScript modules, images and packaged data from the same granted Bundle.
- [x] Untrusted preview content runs in a sandboxed iframe without `allow-same-origin`; it cannot read the parent Console document, cookies, authenticated API responses, navigate the top-level Console, or send external network requests.
- [x] Preview resource requests are read-only and limited to GET/HEAD, the granted Artifact snapshot, safe paths and the grant lifetime; invalid, expired, missing-member and traversal requests do not return content.
- [x] Unsupported or unbuilt outputs and preview errors keep the original download available.
- [x] `/showcase` and its packaged assets continue to load through the main-node deployment.
- [x] No preview-specific DNS, listener or sandbox-port configuration is required; the existing dedicated preview-origin setting is no longer required for this flow.

## Verification

Use the real on-premise main-node HTTP service and the existing Playwright browser flow. Verify the final URL and every Bundle request stay on the configured OMA origin and port; exercise an interactive ZIP fixture, sandbox restrictions, grant expiry, traversal and download fallback. Verify `/showcase` on the same running deployment. Run applicable main-node and Console type/test checks, and record environment-blocked browser checks separately.

REST/SDK: keep the preview grant endpoint and DTO aligned; verify actual Node HTTP behavior with the typed SDK and update generated/documented SDK contracts if the returned URL semantics require it. Builder MCP: no tool change; previewing Session results is outside Builder's configuration, validation and publication tasks.

Impact: Console and main-node preview/API paths are affected. Session artifact collection is the source of the preview snapshot. Platform-owned Agents, document extraction, package publication/testing, scheduled/background work, integrations, evaluations, delegation and local runtime behavior do not consume preview URLs and are unaffected. Cloudflare is out of scope.

## Comments

- Claimed by Codex on the current branch. Preserve the pre-existing staged and unstaged changes in this checkout; implement the Session-output slice only.
- The disposable main-node + Playwright flow, five-minute grant-expiry test, and `/showcase/` checks against the actual packaged Showcase build passed; see [verification evidence](../evidence.md). Fixed the request body discovered by the HTTP run. The acceptance criteria and integrated runtime checks for this ticket are satisfied. Separate Standards + Spec code review is a delivery follow-up.
