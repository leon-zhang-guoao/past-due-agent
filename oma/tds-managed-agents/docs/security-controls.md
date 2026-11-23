# Open Managed Agents On-Premise Security Controls

**Scope:** On-premise OMA deployment only  
**Codebase baseline:** `5fbf0ef`  
**Reviewed:** 2026-09-02
**Reviewed and revised by Victor Li**

## 1. Purpose

This document describes the security controls of the Open Managed Agents (OMA)
On-premise OMA solution. It is for solution architects, security
reviewers, and platform operators. It covers OMA application controls and the
deployment decisions required for them to be effective.

This document does not assess an identity provider, model provider, MCP server,
network perimeter, host operating system, or other third-party service. Those
remain separate trust boundaries and require deployment-specific assessment.

## 2. Security architecture

The on-premise architecture separates user-facing control-plane services from
agent execution and from raw credentials.

```text
User via OIDC SSO
       |
       v
On-premise OMA: identity, workspace authorization, resources, event log
       |                                    |
       | scoped execution context           | encrypted credential lookup
       v                                    v
Sandbox / agent harness  --->  oma-vault proxy  --->  approved upstream service
      no raw vault secret          injects auth header
```

The main security objective is to ensure an agent or sandbox never receives a
vault credential as a readable environment variable, file, or session
snapshot. Prompt injection can influence an agent's requested actions, but it
cannot directly disclose a credential that is outside its process boundary.

## 3. Identity and authentication

The production baseline is OIDC SSO. On-premise OMA integrates generic OIDC with
discovery, authorization-code flow, PKCE, issuer validation where configured,
and the `openid`, `email`, and `profile` scopes. OMA normalizes the identity
email, can enforce allowed email domains, and derives identity from controlled
OIDC claims rather than a user-editable display name.

The OIDC client secret, Better Auth signing secret, public origin, redirect URI,
and permitted email domains are deployment secrets/configuration. They must be
stored in the operator's secret manager and rotated according to enterprise
policy. Where OIDC SSO is mandated, the operator should disable or restrict any
unused local authentication paths.

Protected API requests are authenticated by an OIDC-backed cookie session or a
valid API key. API keys resolve to a tenant/workspace server-side; a caller
cannot select another workspace by inserting a tenant identifier into a request
body. Authentication failures are rejected before protected resource routes.

## 4. Workspace isolation and authorization

Every protected request has one active workspace. A user's requested active
workspace is accepted only after membership validation. Resource lookups must
be scoped to that active workspace, covering agents, sessions, environments,
vaults, credentials, files, memory stores, skills, model cards, API keys, and
integrations.

OMA currently defines workspace roles: `owner`, `admin`, `operator`, and
`member`. RBAC is enforced server-side through an authorization context that
binds the active workspace, authenticated principal, and membership role before
an action is authorized. Resource ownership is also checked so a resource from
another workspace cannot satisfy an authorization request.

| Role | Baseline capability |
|---|---|
| Owner / admin | Manage workspace resources within the authorization surface. |
| Operator | Create, update, and archive supported resources. |
| Member | Create supported resources and modify/archive their own resources. |

RBAC distinguishes platform-level and workspace-level authority. A platform
super admin administers organization-wide entitlements but does not
automatically gain access to the business content in every workspace. Workspace
owners and admins manage workspace resources and members; operators and members
have only the actions granted by the authorization model and resource ownership.
Vault credential management is separately represented as a sensitive action.
Authorization is enforced server-side; hiding a Console menu is never treated
as an authorization control.

## 5. Entitlements for advanced capabilities

OMA is actively evolving its permissions model. A first entitlement layer
provides a strict default-deny control for advanced capabilities per workspace:
`workflow_catalog`, `workflow_runs`, `evaluation_plans`, and `eval_runs`.

Only a platform super admin manages these entitlements in Organization Settings
for workspaces in that organization. The current bootstrap mechanism derives
super-admin status from verified SSO email matching
`OMA_SUPER_ADMIN_EMAILS`; comparisons must be trimmed and case-insensitive.
Being a super admin permits entitlement administration but does not, by itself,
grant business-content access to every workspace.

When an entitlement is disabled, OMA hides the related Console entry and the
server rejects direct API/SDK access. Enabling an entitlement does not grant a
user permission to perform every action. The intended decision model is:

```text
workspace entitlement enabled
AND current role has the required permission
AND target resource is accessible
```

Parent/child dependencies are maintained: Workflow Catalog precedes Workflow
Runs, and Evaluation Plans precede Eval Runs. This keeps a child execution
feature from being enabled without its governing capability.

## 6. Credential and secret protection

Vaults and credentials are workspace-scoped. Credential authentication payloads
are encrypted at rest with AES-GCM. The encrypted payload protects stored data;
it does not replace access control to the database, encryption key, backups, or
host that runs `oma-vault`.

At runtime, the sandbox routes outbound HTTPS through the `oma-vault` sidecar.
The sidecar reads the active credential from the protected store and injects the
authorization header only while forwarding the request. The sandbox receives
the upstream response, never the raw token. The proxy's CA is provisioned into
the sandbox trust configuration so the proxy path can be authenticated.

Attach only task-specific vaults. The upstream identity represented by a vault
credential must use least privilege and narrowly scoped OAuth/API permissions.
An agent authorized to call a powerful upstream tool can still perform that
tool's permitted side effects; the vault boundary protects secret disclosure,
not business approval policy.

## 7. Agent, tool, MCP, and isolated execution plane

Agent configuration determines which built-in and custom tools are available.
Toolsets support explicit enablement and per-tool confirmation policies. Browser
tooling is opt-in. Production agents should have only task-required tools, with
confirmation for consequential write, financial, administrative, or external
communication actions.

MCP server configuration supports tool allow lists and deny lists; a deny entry
overrides an allow entry. If neither list is configured, compatibility behavior
exposes all tools reported by the MCP server. Production deployments should use
an explicit allow list for every non-trivial MCP connection and independently
assess the MCP server's own authentication, authorization, validation, and
logging.

### Self-hosted isolated sandbox

On-premise OMA supports OpenShell and OpenSandbox as the isolated execution
plane for untrusted prompts, repositories, code, and attachments. The OMA
control plane dispatches work to a separately deployed `sandbox-worker`, which
is bound to the selected environment and provider. The worker is the provider
integration boundary: it creates, attaches to, runs commands in, and destroys
the isolated sandbox. This keeps the OMA API/control-plane process separate
from the sandbox runtime and its host-level access.

OpenShell supports an on-premise gateway and policy configuration. OpenSandbox
uses its provider API for sandbox creation, connection, command execution,
interruption, and lifecycle management. Environment binding ensures a session
uses only a provider enabled for that environment; the control plane rejects a
binding that is not enabled by the deployment configuration.

The sandbox orchestrator provisions vault outbound context before command
execution and fails a session when an attached read-only memory store cannot be
mounted with enforced read-only access. Operators should use provider policy to
set image allow lists, CPU/memory/time limits, filesystem restrictions, network
egress allow lists, and lifecycle/idle-destruction policy. The `sandbox-worker`
must run under a minimally privileged service identity, have only the provider
credentials it needs, and be deployed on a separate trusted execution plane.

`LocalSubprocessSandbox` exists solely for trusted local development. It is not
the production isolation model and must not be used for untrusted workloads.

## 8. Data integrity, auditability, and availability

Sessions use an append-only event log. Events are durably persisted before
broadcast, enabling recovery and replay after a process failure. Logs may hold
user and agent content, so operators must set access, retention, export, and
deletion policies appropriate to their data classification.

Memory content carries a SHA-256 hash and supports conditional writes to reject
stale updates. Each change creates an immutable version. Version redaction
removes content, path, hash, and size from an earlier version while retaining
the audit record; OMA refuses to redact the live head before replacement.

On-premise OMA provides in-process rate-limit gates for authentication, API writes,
and per-workspace session creation. They are suitable for a single process. A
multi-replica on-premise deployment must use a shared rate-limit service or an
equivalent gateway/WAF control. Operators should also set quotas, centralized
logging, alerts, backups, restore tests, vulnerability patching, and key
rotation procedures.

## 9. Current limitations and strengthening roadmap

OMA is under active development. The entitlement layer is deliberately narrow
and should not be confused with a complete enterprise permission system.

- Fine-grained resource visibility is being strengthened. The target model
  makes Sessions, Files, Memory, Agents, and Skills private by default, with
  explicit `private` or `workspace` sharing and ownership checks.
- Enforcement must cover all paths, not only list pages: details, downloads,
  event/SSE streams, resource binding, execution inputs, and SDK APIs. The
  initial priority is Sessions, Files, and vault metadata, then Memory, Agents,
  and Skills.
- Super-admin status is currently configuration-backed. A future organization
  role store may provide dynamic administration without redeploying, while
  retaining auditability and separation from workspace roles.
- The current role/action model remains broader than a complete permission
  catalog. Advanced-feature access, resource visibility, and action-level
  permissions will continue to be separated rather than overloaded into a
  single ACL.
- Local rate limiting is process-local. A multi-replica deployment requires a
  shared rate-limit service or equivalent gateway/WAF control.
- OpenShell/OpenSandbox provide the isolated execution plane, but their actual
  isolation strength depends on the deployed provider policy, image, network,
  worker identity, and host infrastructure. These must be independently
  reviewed and monitored.
- OMA does not claim that tool policies or prompts alone prevent prompt
  injection. Defense in depth - least-privilege tools, entitlement gates,
  confirmation, sandbox isolation, egress controls, and upstream least
  privilege - remains necessary.

## 10. Recommended on-premise production baseline

1. Use OIDC SSO, verified identity claims, approved email domains, and a
   protected secret manager for OIDC and session-signing secrets.
2. Establish each workspace as a trust boundary; grant the least privileged
   workspace role and revoke inactive API keys/memberships.
3. Keep advanced entitlements default-off; allow only super admins to enable
   them after workspace review.
4. Use encrypted vault storage, minimal upstream scopes, explicit MCP allow
   lists, and a protected `oma-vault` sidecar.
5. Use an isolated sandbox and controlled egress for any untrusted workload.
6. Deploy shared rate limiting for replicas; centralize logs; test restores;
   patch dependencies; and exercise incident response and key rotation.
