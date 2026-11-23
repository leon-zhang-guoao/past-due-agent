# Ticket 01 verification evidence

Ticket: [01-session-output-same-origin-preview.md](issues/01-session-output-same-origin-preview.md)

## Implemented

- Added an authenticated SDK/Node route that mints a five-minute, read-only capability URL on the configured `PUBLIC_BASE_URL` origin for a readable Session HTML or ZIP output.
- The browser run exposed that the access middleware requires a JSON object on this POST; the Console and typed SDK now send `{}` so the route succeeds through the real entry point.
- Serves bounded in-memory ZIP members at that same origin and embeds the untrusted document in an iframe sandbox without `allow-same-origin`; CSP, safe paths, size limits, expiry and GET/HEAD-only serving constrain the capability.
- Added Session Outputs preview controls while preserving the artifact download link; documented the typed SDK method and generated DTO.
- Added an opt-in Playwright flow against a disposable main-node deployment. It creates a Session and ZIP fixture, opens the Console preview, checks same-origin requests, relative CSS/module/data/image loading, sandbox restrictions, blocked external requests, invalid/missing paths, the typed SDK route, download presence and `/showcase`.

## Checks

- `pnpm --filter @open-managed-agents/main-node typecheck` — passed.
- `pnpm --filter managed-agents-console typecheck` — passed.
- `pnpm --filter @openma/sdk build` — passed; generated wire types are current.
- `pnpm --filter managed-agents-console exec vitest run src/pages/session-detail/Panels.test.tsx` — 5 passed.
- `pnpm --filter @open-managed-agents/main-node exec vitest run test/session-output-preview-browser.test.ts` with a disposable main-node, SQLite database, output directory and installed Google Chrome — passed. The flow checked the actual route directly and via SDK, same-origin URL and file requests, relative CSS/module/data/image loading, parent/cookie/API isolation, blocked external requests, missing/traversal paths, POST rejection, download presence and `/showcase/` returning 200.
- `pnpm --filter @open-managed-agents/main-node exec vitest run test/session-output-preview.test.ts` — passed; fake timers verify a grant is 404 after the five-minute lifetime.
- `git diff --check` — passed.

## Other failures observed

- A broader Console test invocation reported failures in credential update and Paperless document picker tests, outside this ticket's preview changes.
- `test/sdk-session-contract.test.ts` reported a failure in an existing artifact-retention assertion (`sweepExpired` expected a staged artifact to be removed); this is outside the preview route.

No deployment or data migration was performed. The temporary service, databases and fixture files were removed. The working tree contains pre-existing staged and unstaged changes, including overlapping files; preserve those changes and do not commit this implementation until the combined diff is reviewed.

## Ticket 02: Saved Artifact preview

- Restored the saved Artifact library and its immutable BlobStore snapshots, tenant ownership records, list/save/download REST routes, typed SDK methods and Console library entry point. Saved previews call the same `SessionOutputPreview.mint()` path used by Session outputs; preview grants contain only the saved bytes and expire after five minutes.
- `pnpm --filter @open-managed-agents/main-node typecheck` — passed.
- `pnpm --filter managed-agents-console typecheck` — passed.
- `pnpm --filter @openma/sdk build` and `pnpm --filter @openma/sdk check:wire-types` — passed; API types generated from source.
- `pnpm --filter managed-agents-console exec vitest run src/pages/ArtifactsList.test.tsx src/pages/session-detail/Panels.test.tsx` — 7 passed.
- `pnpm --filter @open-managed-agents/main-node exec vitest run test/sdk-artifact-library-contract.test.ts test/session-output-preview.test.ts test/resource-access-store.test.ts test/resource-access-boundary.test.ts` — 166 passed. The saved Artifact contract uses the real service and Node route with the typed SDK; it verifies owner/viewer/foreign authorization, list/save/download, two independent Bundle grants, cross-Artifact member denial, invalid member denial, and preview/download/list after deleting the source Session and collected-output directory. Resource access store and both public HTTP boundary aliases also pass.
- `pnpm --filter @open-managed-agents/main-node exec vitest run test/resource-access-boundary.test.ts` — 149 passed, including both `/v1` and `/v1/oma` boundaries. `test/resource-access-store.test.ts` — 15 passed.
- Final disposable main-node + installed Chrome Playwright flow against the freshly built Console — passed. The browser signs up, creates a Session and Bundle, saves via Session detail, checks same-origin Session preview, deletes the source output directory and Session row, opens the saved entry from `/artifacts`, and verifies relative CSS/module/data/image loading, iframe isolation, blocked Console/external access, same-origin requests, download presence and the actual packaged `/showcase/` page. Temporary listener and fixture directory were stopped and removed.
- REST/SDK contract: `POST /v1/artifacts/:id/preview` returns the shared `ArtifactPreviewGrant`; `ArtifactsResource.preview()` returns the typed URL/expiry DTO, and SDK docs describe `save`, `list`, `preview` and `download`. The real-browser/SDK checks exercise the Node HTTP route. Builder MCP: no tool change; finished Artifact review does not configure, validate or publish Agents.
- No deployment or database migration was performed. Schema creation is additive at main-node startup. Source cleanup in the browser test used only its disposable SQLite database.

### Broader checks and limits

- Full Console suite — 232 passed, 3 failed in unrelated credential-update and Paperless document-picker expectations; the focused affected Console tests pass.
- Full main-node suite was run before the added resource-access fixture updates and finished with 775 passed, 46 failed, 15 skipped and one `EPERM` local-listener error. Failures included unrelated existing session-artifact, install-bridge, Paperless, session-file-quota and database fixture expectations. After adding the `artifact` type to fixtures, the boundary suite passed (149 tests); the broad suite was not rerun.
- `test/resource-access-route.test.ts` has 24 passing and 3 failing assertions that expect non-admin operators or API keys to change resource visibility, while the route explicitly requires a human workspace admin. These cases are outside saved Artifact preview; no policy was weakened to satisfy them.
- Standards + Spec review was not run because the installed `mattpocock-skills:code-review` workflow requires a fixed-point ref supplied by the user; none was specified. No commit was created because the checkout contains extensive pre-existing staged and unstaged changes, including staged deletions that overlap the restored library.

## Clean worktree reconciliation checks (2026-11-11)

The feature was transferred onto a clean `HEAD` worktree on `codex/same-origin-preview`; unrelated staged changes from the original checkout were not transferred. After resolving overlap with the old virtual-host preview implementation:

- Node typecheck — passed.
- Console typecheck — passed.
- SDK build and `check:wire-types` — passed.
- Preview, saved Artifact, access-store and public-boundary tests — 167 passed.
- Focused Artifacts and Session outputs UI tests — 8 passed.
- `resource-access-route.test.ts` — 24 passed, 3 failed in the already documented operator/API-key permission expectations.
- The opt-in browser test was skipped in this clean worktree because no disposable server/database/output paths were configured. The earlier real Chrome run documented above was performed during implementation; this reconciliation run did not repeat it.
- `git diff --check` — passed.
