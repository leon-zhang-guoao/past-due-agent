# Business Agent Builder integration verification

Integration branch `codex/business-agent-builder-evolution` started at `c2c7c2d`. The [spec](spec.md) and [implementation tickets](issues/) record each workflow's acceptance and exercised boundaries.

## Integration baseline and final review

The pre-07 integration revision `ec7b68f` ran the full Console and Main Node suites. Console reported 255 passes and 6 failures. Main Node reported 894 passes, 15 skips and 23 failures. The Node failure set matches the original branch baseline after correcting the outdated JSON attachment assertion. The Console failure set also reproduced before the callable composition merge.

At integrated candidate `0887003`, the focused real Node, Console, type and SDK checks passed as recorded in ticket 07. The full Console suite reported 256 passes with the same 6 failures. The full Main Node suite reproduced the 23 baseline failures and additionally surfaced a sequence-number collision in the Builder runtime fixture. That fixture requires a stable sequence anchor before final verification.

Standards and Spec reviewers independently examined `c2c7c2d...0887003`. Their findings are being addressed on a separate review-fix branch. They cover existing callable version semantics, effective Harness validation, version-aware MCP dependency discovery, safe editing of an existing callable roster, provenance of delegated replies, transfer of a stranded claim, and the evidence supplied to improvement generation.

## Final review fixes

| Path | Pre-change impact and verification |
| --- | --- |
| Console, Node Sessions, legacy REST Agent writes, SDK and MCP preflight | Legacy callable references may contain the historical v1 placeholder. Builder-published handoffs must still use their pinned snapshot. Exercise Node delegation and matching preflight through the SDK. Console should explicitly confirm before replacing an unmodeled roster. |
| Agent Packages and Builder MCP | An update inherits the coordinator Harness unless the manifest overrides it. Verify validation and publication for an omitted Harness against a Deep Agents coordinator. Existing Builder MCP tools inherit corrected Package validation through the API. |
| Session evidence, improvements and access recovery | Evidence is attributed to the primary transcript and its original Agent snapshot. Reject delegated reply anchors, use only selected authorized Artifact content, and permit takeover after a claimant loses eligibility. Exercise existing evidence endpoints through the SDK. |
| Historical configurations and retention | Reuse the saved Builder Package handoff metadata, legacy Session thread defaults and live Artifact availability checks. No migration. |
| Platform-owned Agents, extraction, background work, integrations, Evaluations and local runtimes | Any existing formal Node delegation continues to honor legacy current-version resolution. Internal Session evidence stays excluded. These features do not write Builder evidence or compose a Builder Package through other paths. |

The review fixes were implemented in `096bc3c` and merged with the tracker-only
integration tip in `418ca83`. The regression fixtures first reproduced the
legacy v1 execution, preflight selecting the legacy placeholder, acceptance of
a delegated response anchor, stranded claim, and missing visible legacy roster.
The original full-suite log recorded the SQLite sequence collision. The fixture
now allocates its sequence range from the Session high-water mark while holding
the SQLite write lock. A subsequent run hit the text Builder fixture's 5-second
response wait under load. The fixture now uses a 15-second wait.

- Node passed 205 tests across `ask-oma-builder-runtime.test.ts`,
  `sdk-discovery-contract.test.ts`, `node-thread-executor.test.ts`,
  `sdk-node-runtime.test.ts`, `agent-packages-route.test.ts`,
  `resource-access-boundary.test.ts`, `session-artifact-worker-contract.test.ts`
  and `ask-oma-diagnostic-session-service.test.ts`. The SDK called the actual
  SQLite Node HTTP server for delegation and Builder evidence, covering a
  REST-created coordinator whose legacy v1 placeholder calls current v2,
  Builder-published pins that still call historical v1, and ordinary Package
  edits that preserve published pins. Preflight traverses distinct resolved
  Agent versions and checks Vault coverage for each endpoint. Package validation
  and publication reject a pinned update targeting an existing Deep Agents
  coordinator when its Harness would be inherited. Evidence accepts a legacy
  primary response and rejects a child response. An eligible claimant keeps
  their claim, a demoted claimant cannot take it back, and an authorized
  maintainer can take over. Improvement generation receives selected Artifact
  contents while available and a limitation after deletion.
- Console passed 65 tests across `AgentFormDialog.business-mode.test.tsx`,
  `SessionDetail.response-feedback.test.tsx`, `BuilderEvidence.test.tsx`, and
  `SessionsList.create-title.test.tsx` with `--testTimeout 15000`. The new edit
  cases verify preservation of an unmodeled callable roster and a deliberate,
  visible replacement action.
- Builder MCP passed 8 tests. Node, Console and Builder MCP typechecks and SDK
  generated wire type freshness passed. No SDK methods or wire fields changed.
  Existing SDK methods covered validation, publication, version preflight,
  evidence preview and submission, claim and suggestion. Existing Builder MCP
  Package tools call the same revised Node validation. Evidence remains in the
  Console and SDK acting maintainer workflow.
- The review-fix worktree ran no new browser smoke, Postgres or full-suite runs.
  No deployment, data migration or human acceptance occurred in this worktree.

## Final integration

At product revision `b3bdf97`, the integrated application tree matched the reviewed and tested repair branch. The focused repair checks covered 205 Node, 65 Console and 8 Builder MCP tests. The final integration additionally ran these checks:

| Check | Result |
| --- | --- |
| Full Console Vitest | 258 passed and 6 failed. The failing test names exactly match pre-07 integration. |
| Full Main Node Vitest with real loopback fixtures | 895 passed, 15 skipped and 23 failed. The failing test names exactly match pre-07 integration. The Builder sequence collision no longer reproduces. |
| SDK test, build, declarations and wire types | 47 contract tests and 11 SDK surface tests passed, with one existing skip. |
| Builder MCP | 8 tests passed with loopback access. |
| Node, Console and Builder MCP typechecks | Passed. |
| Console production build | Passed. |

The seven unique Standards and Spec findings were verified at the affected Node and Console boundaries. Chromium acceptance recorded in the tickets predates the final repair commits. Postgres runtime, live providers and human acceptance remain unverified. The work was integrated locally with no deployment or data migration.
