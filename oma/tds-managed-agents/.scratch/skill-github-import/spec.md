# Import OMA Skills from GitHub

Category: enhancement
Status: ready-for-agent
Execution: planning

The maintainer confirmed the primary test seam on 2026-11-02: one authenticated Main Node import flow shared by the Console and Ask OMA, covering GitHub resolution, pre-install checks, user confirmation, and Workspace Skill creation.

## Problem Statement

Business users currently need a Skill ZIP prepared in the format OMA expects before they can add it to a Workspace. A repository may already contain a complete Skill, but users must locate its `SKILL.md`, package the correct directory, and upload it themselves. Plugin repositories can contain Skills alongside plugin manifests, commands, agents, scripts and other files, so uploading the repository root often does not produce a usable OMA Skill.

Users need a direct, understandable way to request a Skill from a public GitHub repository, while preserving the same installation checks and Workspace governance used for ZIP uploads. Importing files also does not guarantee that platform-specific commands or agent orchestration will work in OMA; this compatibility must be visible before installation.

## Solution

OMA accepts a GitHub repository identifier or URL, finds and previews the selected Skill directory, and imports it into the current Workspace after the user confirms. The same authenticated Main Node import flow serves the Skill page and Ask OMA. Ask OMA can explain and prepare an import, but installation remains an explicit user-confirmed action.

Before persistence, OMA applies the existing Skill validation and governance checks to the exact files that will be imported. BLOCK findings prevent installation; T1/T2 findings remain advisory according to the existing policy. The preview reports the source commit, selected Skill, checks and relevant compatibility limits. An installed Skill is a versioned Workspace resource; it becomes available to an Agent only after an authorized binding, and new Agent versions and Sessions use their normal snapshot behavior.

## User Stories

1. As a Business user, I want to enter a GitHub repository such as `cathrynlavery/diagram-design`, so that I can request a Skill without preparing a ZIP.
2. As a Business user, I want to paste a GitHub URL to a repository or subdirectory, so that I can identify the exact source using a link I already have.
3. As a Business user, I want OMA to find Skills in a repository that contains multiple directories or plugins, so that I can select the Skill I intended to install.
4. As a Business user, I want OMA to explain when a supplied repository or directory does not contain a valid Skill, so that I can correct the source.
5. As a Business user, I want to preview the Skill name, description, files, source path, commit and license before installation, so that I know what will enter my Workspace.
6. As a Business user, I want to see security and compatibility findings before installation, so that I can make an informed decision.
7. As a Business user, I want to confirm installation after reviewing the preview, so that a pasted URL alone does not silently create a Workspace resource.
8. As a Business user, I want a successful import to create a normal versioned Skill with Workspace visibility, so that I can manage and bind it like other OMA Skills.
9. As a Business user, I want to initiate the same import from Ask OMA in natural language, so that I do not need to know an installation command or Skill file layout.
10. As a Business user, I want Ask OMA to show the import preview and ask me to confirm, so that automated assistance preserves my control over Workspace changes.
11. As a Business user, I want Ask OMA to state when a Skill's commands, agents, tools or plugin behavior are not supported by OMA, so that import is not presented as full plugin compatibility.
12. As a Skill manager, I want to bind an imported Skill to an Agent through the existing Agent configuration flow, so that selected Agents can use it.
13. As an Agent owner, I want a new binding to take effect through a new Agent version and Session, so that existing snapshots remain reproducible.
14. As a Skill manager, I want to update an imported Skill from a selected newer commit as a new Skill version, so that changes are reviewable and do not silently follow a moving branch.
15. As a Skill manager, I want provenance retained for each imported version, so that I can identify its repository, source path and immutable commit.
16. As a Workspace administrator, I want imports to obey the same `skill.create` authorization and ownership rules as other Skill creation, so that importing cannot grant extra Workspace permissions.
17. As a Workspace administrator, I want a BLOCK finding to prevent persistence regardless of whether files came from a ZIP or GitHub, so that the new entry point does not weaken governance.
18. As a Workspace administrator, I want T1/T2 findings surfaced as advisories under the current policy, so that reviewers can distinguish warnings from hard blocks.
19. As a Skill author, I want invalid paths, traversal entries, oversized bundles and excessive file counts rejected, so that imports cannot escape the Skill root or exhaust platform resources.
20. As a Skill author, I want ordinary explanatory comments and documentation not to be treated as credentials without evidence of an actual secret, so that compliant Skills are not blocked by false positives.
21. As a Workspace user, I want a failed import to leave no partial Skill or version behind, so that retrying does not expose incomplete content.
22. As a Workspace operator, I want GitHub retrieval failures and rate limits to produce clear, retryable errors, so that network problems are not confused with security rejection.
23. As a Workspace operator, I want import requests restricted to supported GitHub sources and bounded content retrieval, so that arbitrary URLs cannot turn the importer into an SSRF or unbounded download path.
24. As a maintainer, I want ZIP upload and GitHub import to converge on shared validation, governance and persistence behavior, so that policy fixes apply to every entry point.
25. As a maintainer, I want the existing ZIP upload and SDK file-based creation flows to remain compatible, so that current integrations keep working.
26. As a maintainer, I want the public GitHub Skill repository scenario to be testable through the same authenticated Main Node boundary used by product callers, so that unit tests do not bypass the contract.

## Implementation Decisions

### Product and authorization

- The initial delivery target is the on-premise `apps/main-node` platform, its Console client and Ask OMA integration. Cloudflare parity is not implied.
- Add a GitHub import affordance to the Skill page and an Ask OMA entry point. Both use one authenticated Main Node import capability. Do not expose `npx skills add` or require users to run a package manager.
- Ask OMA receives a narrow import preview/confirmation capability. It does not receive arbitrary network, shell, repository write or general Workspace mutation access.
- Import preparation is read-only. The final create/version action requires explicit confirmation through the product flow and the caller's normal Skill create authorization.
- Create an imported Skill using the current effective principal as creator, current Workspace tenant, and user-selected supported visibility. Do not let repository metadata choose visibility or ownership.

### Console design and interaction

- Use the [interactive design prototype](github-import-design.html) as the visual and interaction reference, adapted to the existing Console design system. It shows a focused work area for the import and a secondary summary of source, selected Skill, resolved commit and destination. Keep the existing ZIP upload available.
- Start with a clearly labelled repository or GitHub URL field and a **Find skills** action. Present the discovered candidates with their names, descriptions and paths; allow the user to select the intended Skill and proceed to review. A single candidate may be selected for the user, but still requires review and explicit confirmation.
- The review presents the selected source, immutable commit, file inventory and license when available, security findings grouped by governance tier, runtime compatibility notes and the selected Workspace destination. Provide private/workspace visibility using the existing authorization and defaults, and explain that use requires an Agent binding and a new Agent version/Session.
- Show actionable BLOCK findings with their file, location where available, explanation and remediation; disable installation while any BLOCK remains and offer a way to return, correct the source and rerun checks. T1/T2 findings are visibly advisory and do not disable installation under the existing policy. An unknown, pending or failed scan must never appear as a successful security check or permit installation.
- Support loading, empty discovery, invalid input, authorization, network and scan failure states with clear recovery actions. Changing the source or Skill invalidates its previous review and confirmation. Preserve keyboard access, visible focus, accessible labels and error announcements; the current Console scope is desktop Web App.
- The prototype's repository, candidate and finding text are illustrative. Its mock check-result selector and simulated install are design-only controls and must not ship as real security or installation outcomes. Actual status, metadata and findings come from the authenticated import service.

### Source resolution and import contract

- Accept canonical GitHub repository identifiers and supported `github.com` repository/tree/blob URLs. Resolve to a fixed commit SHA before preview. Branch names and default-branch aliases are inputs only; persistence records the resolved immutable commit.
- For a repository with one Skill, offer that Skill directly. For repositories or plugin directories containing multiple Skills, enumerate valid candidates and require selection. A URL to a specific Skill directory selects that directory.
- A candidate Skill is a directory with a root `SKILL.md`; imported filenames are normalized relative to that directory. A repository root without a valid Skill is not imported as an arbitrary bundle.
- Read plugin manifests only to discover candidate Skill paths and compatibility metadata. Do not interpret plugin hooks, commands, agents, or marketplace installation behavior as automatically supported OMA features.
- Retrieve source files from GitHub using bounded, platform-controlled requests. Restrict hosts and URL forms, reject unsupported redirects and path escapes, and enforce the existing Skill file-count, per-file, total-size and path constraints. The importer does not clone or execute repository code, install dependencies, or run scripts during preview.
- Persist source provenance with the Skill version: canonical repository, selected path, resolved commit SHA, and source license when present. An update imports an explicitly selected commit as a new immutable version; it never tracks a branch automatically.
- Provide a preview operation that returns the candidate metadata, bounded file inventory, governance findings and compatibility notes without persisting a Skill. The install operation resolves and verifies the same commit and files, then creates the Skill/version atomically. If the source changes or the commit cannot be verified between preview and confirmation, require a fresh preview.

### Governance and compatibility

- Reuse the same file validation, Skill parsing, `assessSkillUpload` governance and persistence semantics as ZIP and JSON file creation. Refactor shared behavior at the service boundary rather than implementing a second scanner.
- Run checks against the exact normalized files to be persisted. BLOCK findings prevent persistence; T1/T2 findings remain advisories under the current governance contract. Return findings in the preview and on rejected installation.
- Treat false-positive correction as part of this shared policy boundary. In particular, benign Python comments/docstrings and instructional examples must not trigger BLOCK absent an actual credential pattern.
- Compatibility preview distinguishes portable Skill prompt/assets/scripts from OMA runtime capabilities. It identifies unsupported Claude/Codex plugin commands, hooks, agents or orchestration when detected; it does not claim these features were installed.
- Successful import means the versioned Skill is stored and governed. It does not automatically bind the Skill to all Agents. Existing Agent version and Session snapshots remain immutable.

### API and module boundaries

- Add a Main Node preview/import contract for authenticated Skill import. The preview returns candidates and structured checks; the confirmed operation takes the selected candidate, immutable source revision, visibility and any supported display-title override.
- The import service owns GitHub URL parsing, commit resolution, candidate discovery, bounded file retrieval and source provenance. It calls the existing Skill creation/version service for validation, governance and persistence.
- Console and Ask OMA are clients of this same service. The ZIP endpoint and SDK `createFromFiles` behavior stay supported; SDK methods for GitHub import are included if the new public REST contract is exposed to SDK callers.
- Use existing Workspace authorization and audit conventions. Import must not bypass `skill.create`, Resource Visibility, Resource Owner, tenant isolation or API-key principal semantics.

### Scope and impact analysis

| Path | Impact |
| --- | --- |
| Console/API | Add repository input, candidate selection, preview, findings and explicit install; authenticated Main Node endpoint is authoritative. |
| Platform-owned Agents and document extraction | No new Skill binding is applied implicitly. Verify Ask OMA itself can call only the narrow import capability; document extraction Agents remain unaffected. |
| Package publication/testing | Review Agent Package Skill recommendation/binding flows; importing does not automatically modify Packages or publish Agents. |
| Scheduled/background work | No automatic scheduled import or branch refresh; background import is out of scope for the initial flow. |
| Integrations | GitHub is a source transport only; imported Skill content does not configure MCP servers, credentials or external integrations. |
| Evaluations | Do not mutate existing evaluation Agent snapshots; include import-to-new-version behavior in representative evaluation setup if it consumes Skills. |
| Delegation | Callable Agents and reviewer orchestration in a source plugin are not imported as OMA delegation configuration. |
| Local runtimes | Normal versioned Skill mounting remains the runtime path; verify imported file paths and assets through the existing Skill runtime. |
| Historical data | Existing Skills, versions, Agent snapshots and Session snapshots remain readable and unchanged. New provenance is optional for historical versions. |

## Testing Decisions

Good tests assert observable behavior at the authenticated Main Node boundary: source resolution, preview results, findings, authorization responses, persisted Skill files/provenance and absence of persistence on failure. Tests must use production-relevant governance validation and must not mock the validation or persistence contract. External GitHub responses may be served by a deterministic local HTTP fixture; no test executes imported scripts.

- **Primary acceptance seam, confirmed by the maintainer:** exercise the real authenticated Main Node preview and confirmed import flow with deterministic GitHub responses and the real Skill service/governance enabled. Verify that a repository identifier resolves to the selected `SKILL.md` directory, preview reveals the immutable commit and scan results, confirmation stores the normalized files as a Workspace Skill, and rejection or BLOCK leaves no Skill persisted.
- Test the provided `cathrynlavery/diagram-design` style of repository: one Skill, a nested Skill directory, and a repository/plugin containing multiple Skills. Ensure selected directory contents—not the repository root or neighboring Skills—are persisted.
- Verify valid import plus neighboring ZIP and JSON file-based creation produce equivalent governance decisions and versioned Skill behavior.
- Verify critical security cases through the same boundary: unsupported host/scheme, malformed URL, redirect escape, unresolved/moving ref, commit mismatch, path traversal, symlink or special file if representable, oversized response, excessive file count, invalid UTF-8 `SKILL.md`, non-Skill directory, rate limit and network failure.
- Verify an actual credential pattern is BLOCKed, benign Python comment/docstring examples do not create a BLOCK, and T1/T2 findings remain advisory. Assert no partial write on each blocked/rejected case.
- Verify unauthorized principals cannot preview private resources or create Skills; API Key authorization uses that key's assigned role/scope; tenant boundaries, owner attribution and visibility are preserved.
- Verify Ask OMA can prepare and present an import preview, cannot persist before explicit confirmation, and cannot access arbitrary URLs, shell, repository credentials or unrelated Workspace files.
- Verify the Console's source entry, candidate selection, review, visibility choice, back/retry and confirmation flows with actual service responses; cover loading, empty/error, T1/T2 advisory and BLOCK states. Check keyboard operation and desktop layouts. Changing source or selection must invalidate the prior review. No example finding or simulated success may appear as a real result.
- Verify imported assets/scripts are mounted by the existing Skill runtime after explicit Agent binding; the runtime does not install plugin commands, hooks or Agents. Existing Agent and Session snapshots remain unchanged.
- Prior art: Main Node Skill route and governance tests, SDK Skill resource tests, Console Skill page tests, Ask OMA Builder tests, and Skill mount/runtime tests. Add coverage at the highest existing route/service seam and only add narrower tests where they establish parser or security boundaries.
- REST additions require typed SDK consistency and Builder MCP impact review per the repository verification guide. Report checks run and any blocked integration tests; do not claim production behavior without deployed verification.

## Out of Scope

- Installing or executing `npx skills add` or any repository-supplied package manager command.
- Importing arbitrary Git hosts, private repositories, Git credentials, or GitHub App OAuth in the first release.
- Automatically executing imported scripts, installing dependencies, running hooks or enabling code execution during preview or installation.
- Full compatibility with Claude Code/Codex plugins, including plugin commands, hooks, agents, slash-command registration, dynamic tool installation and marketplace manifests.
- Automatically creating callable Agents, changing an Agent Package, binding the Skill to every Agent, publishing an Agent, or changing existing Session snapshots.
- Automatic branch tracking, background update checks, unattended updates or deployment.
- Cloudflare parity, repository write access, production deployment and data migration.

## Further Notes

- The OMA Skill registry uses versioned Skill definitions and per-Session Skill runtime mounting. Installation and Agent activation are separate lifecycle steps.
- [Console design prototype](github-import-design.html) illustrates the proposed flow and sample states; it is not wired to GitHub, scanning or installation. Source lint passed. Browser and responsive screenshot review could not be completed because local browser access was blocked and the inspector could not start a local server.
- Workspace authorization distinguishes Workspace Role, Resource Visibility, Resource Owner and Resource Binding. Import must preserve these existing semantics.
- This spec authorizes no deployment or production import. The existing uncommitted workspace changes observed while creating this spec are unrelated and must be preserved.
