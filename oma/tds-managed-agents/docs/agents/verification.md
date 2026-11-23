# Verification for OMA engineering work

Use the impact-analysis requirements in root `AGENTS.md` before implementation.
Default to on-premise Node. Choose commands by the actual changed contract and
its callers; the table below is a starting point, not an exhaustive test plan.

## Applicable commands

Run these from the repository root with the workspace's installed dependencies.
Read current package scripts and test configuration before execution.

| Affected area | Checks |
| --- | --- |
| Main-node API/services and internal callers | `pnpm --filter @open-managed-agents/main-node typecheck`; `pnpm --filter @open-managed-agents/main-node test -- test/<relevant>.test.ts`; broaden to its full `test` suite when appropriate. |
| Execution plane / Session runtime | Relevant package `test` / `typecheck` scripts, plus main-node entry-point tests and representative recovery/delegation paths. |
| Sandbox worker / sandbox contracts | `pnpm --filter @open-managed-agents/sandbox-worker typecheck`; `pnpm --filter @open-managed-agents/sandbox-worker test`; applicable sandbox package and main-node integration checks. |
| Console | `pnpm --filter managed-agents-console typecheck`; `pnpm --filter managed-agents-console test`; verify relevant real UI/API behavior. |
| Broader on-premise types | `pnpm run typecheck:node`, plus changed packages outside that script's coverage. |
| Browser flow | An applicable existing Playwright test through `pnpm run test:e2e -- <test-path>`, with the documented server/fixtures available, or a recorded manual runtime scenario. |
| Public CLI / SDK | Relevant package build/type/test checks and representative consumer flow; include the required changeset for package changes. |
| Docs / developer skill configuration only | Check links, instructions, command references, installation integrity and actual Codex skill discovery. Runtime tests are unnecessary when application behavior is untouched. |

Root `pnpm test` starts with a Cloudflare Workers-configured Vitest suite; root
`pnpm typecheck` also starts with the root TypeScript project. They are not the
default on-premise verification commands. Do not add Cloudflare parity work to
make an unrelated root check green. Record any out-of-scope failure accurately.
Package suites alone do not prove that a complete UI/runtime flow works.

## REST, SDK and Builder MCP contracts

Every REST API addition, change or removal must include a REST/SDK contract
review and a separate Builder MCP impact decision in the same change.
This applies to shared services and serializers that alter the public contract,
even when route files are untouched. Default to the on-premise Node entry point.

### REST and TypeScript SDK: mandatory consistency

- Public product APIs must have matching, discoverable, typed support in
  `packages/sdk`. Synchronize methods/paths, inputs, actual wire responses,
  defaults, nullability, validation/errors, authorization requirements,
  pagination/filtering, idempotency and streaming/resume semantics as applicable.
  Include new capabilities and fields as well as existing methods. A `raw()`
  escape hatch or a generated internal type alone does not satisfy coverage.
- Ship required SDK methods, DTOs, generated types, exports, usage documentation
  and regression coverage with the REST change. If existing SDK behavior already
  matches a server-only fix, record why no SDK source change is needed and verify
  the affected SDK flow. Internal worker protocols, callbacks and debug endpoints
  may be outside the public SDK contract; document that boundary with evidence.
- For removal or breaking changes, define coordinated REST/SDK deprecation,
  compatibility and migration behavior, including older SDK consumers. Update
  the public package changeset when SDK code changes; this grants no publication
  or deployment authority. An unimplemented SDK dependency leaves the API work
  incomplete rather than silently becoming follow-up work.
- Verify through SDK calls against the actual Node HTTP route with relevant
  service validation enabled; mock external dependencies only as necessary.
  Cover changed success/error cases and applicable legacy, authorization and
  streaming behavior. Run the SDK build/type checks, generated-type freshness
  check and affected tests. URL/body capture or compilation alone is insufficient.

### Builder MCP: mandatory assessment, selective synchronization

- Record `update existing tools`, `add a tool`, or `no tool change`, with the
  affected user task and rationale. Select exposure by Builder's configuration,
  validation, publication and maintenance responsibilities in `CONTEXT.md`;
  REST/SDK coverage does not require one MCP tool per endpoint or field.
- Keep existing tools consistent with the contracts they expose. Add capabilities
  only when they serve a Builder task and fit its identity, authorization,
  visibility, credential and side-effect boundaries. Preserve the configured
  service API Key principal unless an identity change is explicitly in scope.
  Treat unsupported fields or deliberate defaults as design questions before
  labeling them bugs; investigate the advertised schema, documentation and tests.
- For affected tools, verify discovery/schema, parameter handling, returned
  results/errors and the real OMA API boundary. Keep production Session
  collaboration with Operator MCP; Builder test workflows retain their explicit
  execution and evidence boundaries.

Record the contract mapping, MCP decision and verification evidence in the
existing spec/ticket or delivery report. These are completion requirements;
document blocked or unrun checks explicitly. This policy alone is not an
automated CI enforcement mechanism.

## Evidence and completion

For each acceptance condition, record the candidate revision, entry point or
scenario, command/check, observed result and evidence pointer. For bug fixes,
preserve the original failing scenario and rerun it after the fix. Test accepted
behavior and inputs that must remain rejected. Shared-service tests must exercise
real production-relevant validation rather than mocking away the changed contract.

Include affected internal producers, background paths, historical configurations,
missing/default fields, recovery/resume and applicable retention/deletion behavior.
Explain excluded impact paths. Mark blocked/unrun checks separately from passes.

Report code checks, integrated runtime verification, human acceptance, deployment
and data migration as separate facts. Only set a ticket's execution to `done`
when its criteria and the applicable integrated verification have evidence.
