# 08: Make Paperless selection a first-class Session resource workflow

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: 05-browse-and-select-paperless-document
Spec: ../spec.md

## What to build

Expose resource management as a visible Session view and let a user search Paperless, select multiple documents across result pages, inspect each concrete file version/variant, and attach the selected files together.

## Acceptance criteria

- [x] Session has a visible Resources view; the attachment menu also links directly to Paperless browsing.
- [x] Paperless search results support multiple selections across pagination and show useful document/file metadata.
- [x] Each selection can choose its own version and original/archive file, with filename, media type, size and checksum shown before binding.
- [x] Attaching selected files reuses the existing Session resource endpoint and expected-checksum conflict behavior; existing and duplicate resources are clearly surfaced.
- [x] REST/SDK contracts do not change. Builder MCP decision: no tool change; this is Session resource selection in Console.

## Verification

Inspect the rendered Session Resources view and selection state behavior. Console typecheck and focused existing Paperless picker checks are the relevant automated checks; no REST/SDK/Builder MCP contract changes are expected.

## Comments

- Implementing in `codex/paperless-resource-integration`; extends completed ticket 05's Console selection surface without changing REST, SDK or Builder MCP contracts.
- Code is present, but `Execution` remains `in-progress` until Console typecheck and browser behavior can be verified. Typecheck attempt was blocked when pnpm tried to download missing packages and npm registry DNS resolution failed; `git diff --check` passed.
