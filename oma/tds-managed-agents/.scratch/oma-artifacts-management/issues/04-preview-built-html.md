# 04: Preview built HTML and Bundle assets

Category: enhancement
Status: ready-for-agent
Execution: done
Blocked by: 03-download-bundle-as-zip
Spec: ../spec.md

## What to build

Open a built HTML deliverable in the right panel of Session detail or from Artifacts. Use a dedicated preview origin served by OMA with URLs such as `https://preview.example.com/p/<preview-id>/index.html`.

## Acceptance criteria

- [x] Preview opens the declared HTML entry, a validated root `index.html`, or the only nested `index.html` when no root entry exists; ambiguous ZIPs remain rejected. Relative CSS, JavaScript, images and packaged data load from the same Bundle.
- [x] Preview uses an expiring grant scoped to the authorized Artifact snapshot. It cannot use Console credentials, read unrelated files or reach external network resources by default.
- [x] Download remains available when the deployment lacks a preview origin, the project needs a build or backend, or the preview fails.

## Verification

Use a real browser fixture with relative scripts, assets and packaged data on an isolated origin. Exercise entry selection, expired and cross-Artifact grants, unsafe paths and download fallback at the Node boundary. Record REST/SDK parity and Builder MCP impact.

Implemented on `codex/oma-artifacts-04` against integration base `6a11882`.

### Impact and compatibility

| Path | Effect |
| --- | --- |
| Console and Node API | Session replies and Outputs open the right panel. Saved and recent library entries reuse the preview component. Both surfaces preserve Download. |
| Session and Artifact storage | Reuses tenant, Session, and Artifact authorization and verified immutable output snapshots. Historical HTML files and raw ZIPs require no migration. Bundles validate their actual members against the saved manifest. Collected grants expire no later than the recorded output expiry. |
| Scheduled and background work, delegation, local runtimes | Continue to produce outputs through their existing paths. Grant issuance is a read of existing bytes and starts no Agent, worker, Sandbox or application process. |
| Platform-owned Agents, document extraction, Package testing/publication, integrations and evaluation | Preserve their current output and publication contracts. Session preview preserves the existing internal Session visibility guard. |

### REST, SDK and Builder MCP

- `POST /v1/artifacts/:id/preview` maps to `oma.artifacts.preview(id)`. The saved Artifact's current workspace permissions apply.
- `POST /v1/sessions/:sessionId/outputs/artifacts/:id/preview` maps to `oma.artifacts.previewSessionOutput(sessionId, id)`. The caller needs access to Session outputs. Both methods return the generated `ArtifactPreviewGrant` DTO with `url` and `expires_at`.
- Preview-host GET/HEAD serves the grant's verified snapshot and relative resources without API credentials. Unavailable bytes, expired grants and unknown paths return 404. Unsupported HTML or ZIP previews return 422. Missing operator configuration and capacity limits return 503. Downloads preserve their existing URLs and original bytes.
- Builder MCP decision is **no tool change**. Preview inspects operator Session results and saved Artifacts. It does not affect Agent authoring, validation or publication.

### Verification evidence

- `sdk-artifact-library-contract.test.ts` and `session-artifact-worker-contract.test.ts` passed through listening Node HTTP. Verified raw ZIP root entry, explicit nested Bundle entry, standalone HTML, packaged data, expired grants, separate snapshot membership, workspace and tenant permissions, traversal and ZIP symlink rejection, unsupported content, unavailable preview configuration and byte-identical download.
- `artifact-preview-browser.test.ts` passed in real Chrome against a production Console build served by the real main-node entry point with SQLite and Better Auth. Opened the Session Outputs right panel, saved the result and followed its library link. Verified relative CSS, SVG, nested ES module and JSON, opaque iframe access restrictions, blocked Console and external fetch, absence of Cookie and Referer on preview requests, preview host rejection of Console API, and download after unsupported preview. No grant paths appeared in the Node access log.
- Main-node and Console typechecks passed. The Console Artifact library and neighboring Session attachment/provisioning suites passed 15 tests. SDK build, generated wire types, consumer typecheck and 11 runtime tests passed. The optional standalone `http-routes` typecheck reports existing rootDir and evaluation-plan test type errors, reproduced on the ticket 03 baseline.
- The real-browser test is opt-in. Build the Console and start a disposable SQLite main-node with email signup enabled, `CONSOLE_DIR` pointing to the build, and separate Console and preview loopback hostnames. Run the main-node Vitest config for `artifact-preview-browser.test.ts` with `OMA_PREVIEW_TEST_BASE_URL`, `OMA_PREVIEW_TEST_ORIGIN`, `OMA_PREVIEW_TEST_DATABASE` and `OMA_PREVIEW_TEST_OUTPUTS` set to that instance. Set `OMA_PREVIEW_TEST_BROWSER_CHANNEL=chrome` to use installed Chrome.
- Process-local grants require instance affinity between grant issuance and preview requests. The review fix below records Chrome navigation coverage and browser-dependent WebRTC limits. Operator setup and proxy log redaction are documented in [Self-host OMA](../../../docs/self-host.md#artifact-preview-origin). No deployment or data migration occurred.

See the [review-fix verification](../evidence.md) for the follow-up regression checks.
