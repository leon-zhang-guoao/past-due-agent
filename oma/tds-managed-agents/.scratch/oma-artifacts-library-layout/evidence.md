# Verification evidence

## Impact analysis

| Path | Impact |
|---|---|
| Console / API | Console Artifacts page only. Saved Artifact and Session output API calls, request shapes, and permissions are unchanged. |
| Platform-owned Agents | Unaffected; this change does not alter Agent execution or its output collection. |
| Document extraction | Unaffected; document Agents and extraction paths do not use this Console list layout. |
| Package publication / testing | Unaffected; no Package contracts or publication paths changed. |
| Scheduled / background work | Unaffected; no jobs or cleanup behavior changed. |
| Integrations | No integration contract changed. Existing Paperless actions remain available in expanded Recent Session groups. |
| Evaluations | Unaffected; no evaluation flow or evidence format changed. |
| Delegation | Unaffected; no callable Agent or child Session behavior changed. |
| Local runtimes | Unaffected; no runtime or sandbox behavior changed. |
| Data and compatibility | No persisted data, API schema, historical Session snapshot, retention, or deletion behavior changed. The newest group is derived from existing Saved Artifact creation ordering and Recent output collection ordering. |
| Builder MCP | No tool change; this is a Console presentation behavior and does not change Builder configuration, validation, publication, or maintenance tasks. |

## Checks

| Check | Result |
|---|---|
| `pnpm --filter managed-agents-console exec vitest run src/pages/ArtifactsList.test.tsx` | Passed: 5 tests. Covers 40 Session groups, workspace and internal-scroll constraints, newest-group defaults including an initial Saved Artifacts search, independent expansion, keyboard interaction, Preview/Download in both views, preserving explicit expansion across pagination and search, empty search, and returning from the single preview to the list. |
| `pnpm --filter managed-agents-console typecheck` | Passed. |
| `pnpm --filter managed-agents-console build` | Passed. Vite reported its existing SessionDetail chunking and large-chunk warnings. |
| `git diff --check` | Passed. |
| `pnpm --filter managed-agents-console test` | Not fully green: the latest run passed 242/251 tests and failed 9 across 7 unrelated Console test files; the Artifacts page tests pass. Repeated runs varied between 6 and 9 failures in unrelated credential, Agent, Model Card, Paperless, and Session Detail paths. These failures are outside this change's files and contracts. |

## Review follow-up

Spec review identified that the results panels' and empty-preview placeholder's existing `76vh` minimums could exceed the new workspace height on shorter desktop viewports. Both results panels and the placeholder now override that minimum with `lg:min-h-0`; the selected preview iframe can also shrink to the workspace. Regression assertions cover these constraints along with the internal scroll regions.

## Limits

No authenticated browser session or representative production-like Artifacts dataset was available for a manual visual run. The page-level interaction tests verify the viewport-aware layout classes and scroll region contract, while the production build confirms the Tailwind classes compile.

No deployment or data migration was performed.
