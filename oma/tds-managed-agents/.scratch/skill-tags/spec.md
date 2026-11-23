# Skill tags

Add seven suggested labels and allow custom labels. Show tags in the Skills list,
edit them in custom Skill details, and filter the visible list by any selected tag
or by Untagged. Combine the tag filter with Source and text search.

| Path | Impact |
|---|---|
| Console, Node REST and TypeScript SDK | List and detail include tags. A dedicated update action uses existing Skill update permission. Missing tag records read as empty. |
| Built-in Skills | Small set of read-only labels in the existing catalog. |
| JSON, ZIP and GitHub imports | New custom Skills start untagged. Import and governance validation use the same input contracts. |
| Version publication, Agent and Session snapshots, runtime, recovery and delegation | Tags live in a separate workspace and Skill key. Version records, bindings, files and prompts do not consume that key. A concurrent version write cannot overwrite tags. |
| Deletion and retention | A deleted Skill is hidden from the catalog and rejects tag edits. Its tag record is retained alongside its tombstone, outside the execution retention path. |
| Platform Agents, document extraction, Packages, evaluations, schedules, background work and integrations | These flows consume Skill bindings, version data or existing registry metadata. Tags do not participate in execution, eligibility or validation. |
| Builder MCP | No tool change. Existing list and create results pass through additive metadata under the existing workspace visibility filter. Package bindings use IDs and versions. No tag editing tool is needed for that workflow. |

`PATCH /v1/skills/:id/tags` replaces the complete tag list and returns
`{ tags: string[] }`. Empty input array clears it. Accept at most 10 entries
of 32 characters after trimming, deduplicated case insensitively. Existing SDK
methods remain compatible with older deployments where metadata omits tags.
SDK `skills.updateTags(id, tags)` calls the Node endpoint.

Verify using the SDK against the real Node route and enforced access middleware.
Cover legacy/default tags, persistence across publication, invalid requests,
private ownership, built-ins and clearing. Exercise the Console workflow through
its normal list, detail and filter controls.

## Verification

Checked the working tree on 2026-11-09.

- Node Skill routes and SDK discovery contract passed all 34 tests. The SDK
  exercised the actual Node Skill route with enforced resource access,
  including normalization, list and detail reads, publication, permissions,
  invalid metadata writes, clearing and deletion.
- The Console Skills and resource mutation suites passed all 14 tests.
  They exercise suggested and custom labels, the multi-select filter,
  Source, search and old rows without tags.
- Chromium against local Vite and the real Node server passed with an
  isolated SQLite database and a test account. A user added tags in the
  detail dialog, reloaded, filtered by a tag and searched. The API confirmed
  the version identifier was preserved.
- Node and Console type checks passed. SDK wire freshness, build and type
  checks passed. SDK contract tests reported 32 passed and one skipped.
  All eight Builder MCP tests passed with local port access.
- This change requires no schema migration. Verification used local services.
