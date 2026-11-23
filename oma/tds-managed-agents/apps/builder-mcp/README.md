# OMA Builder MCP Server

The OMA Builder MCP Server is the first, intentionally narrow MCP surface for
OMA. It lets a local Coding Agent author and validate portable `agent-packages`
through OMA's authenticated public API.

It currently supports:

- `create_skill` (uses OMA's governed Skills API)
- `list_models` (discovers configured Workspace Model Cards)
- `list_harnesses` (discovers registered Harness manifests)
- `list_skills` (discovers built-in and workspace-visible Custom Skills)
- `create_package_draft`
- `update_package_manifest`
- `validate_package`
- `publish_package` (installs a validated package revision as formal OMA Agents)

Evaluation cases/runs, scheduling, runtime operations, and Operations MCP
are deliberately outside this first release. Publication creates formal OMA
Agent records; endpoint, credential, and session bindings remain operational
configuration owned by OMA.

`create_skill` preserves OMA's governance result. A `BLOCK` finding fails the
MCP call and returns OMA's error and full governance report. `T1` and `T2`
findings follow the current OMA policy: the Skill is created successfully and
the governance report remains in the returned Skill metadata.

`create_skill.visibility` is optional and defaults to `workspace`. `private` is
reserved for a future MCP Client identity flow and is rejected by the current
shared Builder MCP deployment.

Use `list_models` and `list_harnesses` before choosing an Agent model and
Harness. Put the returned `model_id` in the Agent's `model` field. The
`is_default` flag identifies the Workspace's default Model Card. The list
reflects the Builder service API key's view of the Workspace. Configure a Model
Card to make a model discoverable.

Drafts remain portable. Validation and publication on Node check the target
Workspace model configuration and registered Harness. These checks use OMA
configuration and do not probe the model provider.

Use `list_skills` before writing Agent Package bindings. Its optional `source`
is `all` (default), `builtin`, or `custom`; OMA remains the source of truth for
canonical Skill IDs. In the current shared MCP mode, only workspace-visible
Custom Skills are returned; private Skills require a future MCP Client identity.

## Run

The production adapter requires an OMA API endpoint and API key:

```bash
OMA_BASE_URL=http://127.0.0.1:8787 \
OMA_API_KEY=oma-api-key \
BUILDER_MCP_API_KEY=builder-mcp-key \
pnpm --filter @open-managed-agents/builder-mcp start
```

The server listens on `http://127.0.0.1:3008/mcp` by default. Set `PORT` and
`HOST` for another listener. Remote MCP clients must send:

```http
Authorization: Bearer builder-mcp-key
```

Use `/healthz` for a deployment health check.

For local unit tests, an in-memory store can be injected into
`startBuilderMcpServer`; production startup never falls back to that store.

## Independent Docker deployment

From this directory, copy `.env.example` to `.env`, set the three required
values, then start only the Builder MCP stack. Its image resolves the filtered
Builder workspace dependencies without consulting the repository-wide lockfile,
so it does not need credentials for packages used by other OMA services:

```bash
cd apps/builder-mcp
cp .env.example .env
docker compose up --build -d
```

This Compose file does not start or share storage with OMA Server. `OMA_BASE_URL`
must be reachable from the Builder MCP container. For an OMA Server in another
Docker network, attach both containers to a shared operator-managed network and
use the OMA service DNS name; for a separate host, use its internal HTTPS URL.

## Package boundary

An Agent Package contains agent definitions, callable-agent references, MCP
bindings, credential requirements, and references to existing OMA Skills. It
does not contain Files, session environments, Vault IDs, credential IDs, or
secret values. Files are workspace resources bound to a Session at runtime;
the remaining values are runtime or deployment bindings owned by OMA.
