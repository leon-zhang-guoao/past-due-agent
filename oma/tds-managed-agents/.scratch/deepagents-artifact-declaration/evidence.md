# DeepAgents artifact declaration

## Impact before implementation

| Path | Impact |
|---|---|
| Console Agent create/edit | DeepAgents preset must explicitly enable the existing declaration tool when no override is set. Keep explicit disables and the locked default. |
| REST / SDK / Builder MCP | Console submits the existing toolset config. No route, DTO, validation, or Builder MCP tool change. |
| Agent versions, Session snapshots, recovery | Changes apply to newly saved versions and new Sessions. Historical snapshots and resumed runs keep their tools. No migration. |
| Node / sandbox / local runtime | Reuse the existing external turn declaration callback and worker collection. The local runtime still has no callback. No change to sandbox retention, deletion or authorization. |
| Platform Agents / document extraction / evaluations | No internal Agent producer changes. The runtime's existing exclusions remain. |
| Packages / testing, scheduled and background work | Consumers use their chosen Agent version and Session snapshot. No automatic republishing or background work changes. |
| Integrations / delegation | Native options, MCP, and delegation paths are unchanged. No new external publication action. |

## Reproduction

`pnpm --filter managed-agents-console test src/pages/agents/AgentFormDialog.business-mode.test.tsx -t 'publishes artifact declarations'` failed at the Agent update request: the six explicit filesystem tools were present, and declare_artifact was absent.

## Verification

Candidate: working changes on `21fb574`. No deployment or data migration.

- Console Agent editor: all 42 tests in `AgentFormDialog.business-mode.test.tsx` passed. The existing Agent update sends an explicit declaration override, preserves a saved disable, and keeps the toolset default locked.
- Node DeepAgents harness: `deepagents-artifact-tool.test.ts` passed using a controlled model at the model-provider boundary. The configured tool reached the provider request, the harness executed the declaration callback, and the canonical tool use/result events were emitted.
- Worker/HTTP/SDK transfer: `session-artifact-worker-contract.test.ts` passed in the local process fixture. The restricted run timed out because loopback bind returned EPERM; the approved loopback rerun passed both Node tests.
- Console and main-node typechecks and `git diff --check` passed. Separate Standards and Spec reviews identified a misleading inherited value in raw config conversion and fallback compatibility drift; the form now shows the actual inherited value when present, and the compatibility fallback respects an explicit server list.
- No live model, deployed worker, or user's original Session was exercised. The two Node checks cover tool dispatch and transfer separately.
