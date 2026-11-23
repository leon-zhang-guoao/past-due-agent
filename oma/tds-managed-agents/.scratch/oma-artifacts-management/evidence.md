# Artifact review fixes

## ZIP preview wrapper-directory regression (2026-11-13)

The minimal `scct_package/index.html` ZIP reproduced the 422 returned by
`SessionOutputPreview.mint()` when no Bundle entry was declared. Root cause:
ZIP fallback selected only the literal root `index.html`. The fix preserves an
explicit manifest entry, then prefers root `index.html`, then accepts exactly
one ZIP member whose basename is `index.html`; zero or multiple nested matches
remain unsupported.

Impact review: Console Session outputs and saved Artifact preview routes share
the same Node preview service, so both use the corrected selection. Existing
Bundle declarations, artifact bytes, authorization, retention, worker collection,
and download contracts are unchanged. SDK methods and DTOs remain unchanged;
Builder MCP has no preview operation, so no tool change is needed. Platform
Agents, document extraction, scheduled/background work, evaluations,
integrations, delegation and local runtimes do not select preview entries and
are unaffected.

Verification: the new wrapper-directory regression failed before the fix with
`expected true to be false` at the assertion that a grant should be created.
After the fix, `pnpm --filter @open-managed-agents/main-node exec vitest run
--config vitest.config.ts test/session-output-preview.test.ts
test/sdk-artifact-library-contract.test.ts` passed 6 tests, including the
wrapper directory, preserved root preference, ambiguous nested entries,
declared entry behavior and saved Artifact contract. `pnpm --filter
@open-managed-agents/main-node typecheck` and `git diff --check` passed. No
deployment or data migration occurred; browser runtime verification was not
rerun for this focused entry-selection change.

Integration baseline `17f068f`. The failing cases below were reproduced before the respective fixes.

| Path | Impact |
| --- | --- |
| Console, Node REST and SDK | Session Output Save and Preview use the Session detail visibility predicate. Ordinary internal Sessions return 404. A human workspace administrator can read a tagged Ask OMA Session and use the same Artifact actions as for a visible Session, subject to existing resource access. Saved Artifact reads use the workspace policy before searching, paginating or opening bytes. |
| Worker, scheduled and background collection | Manual Collect all uses the current primary turn's Bundle delivery records for the live generation. The pending Bundle counts against file and byte limits and uses the existing collection protection and worker transfer. A successful batch attaches the ZIP to its response. Automatic collection continues to omit current Bundle members from ordinary output discovery. An older declaration stops suppressing ordinary files after a later primary turn is processed. |
| Session snapshots, recovery and retention | Current delivery selection uses persisted Session events, generation and delivery records. Existing records retain their expiry and permissions. No data migration. |
| Platform-owned Agents, document extraction, evaluations, Package publication and tests, integrations, delegation and local runtimes | The changes apply at the Node Session visibility, saved Artifact or external worker collection boundary when these paths use it. Other entry points use their existing authorization, mounted output and publication contracts. |

## REST, SDK and Builder MCP

- `oma.artifacts.save` and `oma.artifacts.previewSessionOutput` call the existing Session-scoped POST routes. The corrected 404 follows Session detail visibility. `oma.artifacts.list`, `download` and `preview` keep their DTOs and enforce the corrected saved Artifact filter.
- `oma.sessions.outputs.collectDirectory` keeps its collection report and download IDs. A pending Bundle appears as a ZIP row, with its existing manifest available from Session Outputs. Successful retries reuse the collected ZIP.
- Preview grants keep `url` and `expires_at`. The preview host serves a trusted wrapper to browser document navigations that send `Sec-Fetch-Dest: document`, and to embeds using `?embed=1`. Programmatic byte and packaged asset reads use the same grant. SDK source and generated wire types already match the REST contract.
- Builder MCP decision is **no tool change**. These changes affect operator access to Session results, workspace Artifacts and browser preview. Builder authoring, publication and evidence tools have no corresponding operations.

## Results

- Real SDK and Node HTTP reproduced the leaked internal Session save. The regression now verifies 404 for ordinary internal Sessions even for admins, 404 for non-admin access to tagged Ask OMA Sessions, and authorized admin and ordinary Session success. A second real main-node check with Better Auth verified the visibility status of detail, save and preview together.
- The SDK authorization parity matrix reproduced an empty-owner shared Artifact bypass. Private, shared, unresolved and invalid ownership cases now agree with the shared policy for list, cursor eligibility, download and preview.
- The real worker/SDK flow reproduced Collect all omitting a pending Bundle. It now downloads a byte-verified ZIP with the expected manifest, attaches a single Artifact to the response, accounts for member count, and avoids offering loose current members or recollecting the finished Bundle in a repeated batch. A later turn with no declaration exposes the former member paths to ordinary collection. A manual SDK request waits for a running background scan and then collects its pending Bundle using the next lease.
- Chrome 157 against a production-built Console and disposable SQLite main-node reproduced external self-navigation both in the Console and a direct preview tab before each fix. The same scenarios now block the request. The browser test also verifies relative CSS, ES modules, SVG and packaged JSON, opaque preview isolation, no Cookie or Referer, unsupported-preview download and direct Session authorization. The [CSP draft](https://w3c.github.io/webappsec-csp/#directive-webrtc) defines `webrtc 'block'`. Enforcement varies by browser. The Chrome test covers HTTP(S) navigation and resource requests. WebRTC egress was outside the verified browser scenarios.
- Passed 11 focused Node tests, 6 worker collection tests, 15 Console tests, 11 SDK runtime tests, SDK build and wire-type freshness, and Node, worker, Console and SDK typechecks. The broader worker run passed 58 tests and failed the unrelated `config.test.ts` case that omits the now-required `OMA_WORKER_NAME`. Its source and test match the integration baseline.
- PostgreSQL, a remote sandbox provider and browsers other than Chrome were outside this verification. No deployment or data migration.
