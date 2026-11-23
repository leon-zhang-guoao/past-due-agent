# OpenSandbox DNS Profile proposal

Current implementation: organization-wide primary/standby DNS with manual verification and activation. See [Enterprise DNS configuration and operation](zh-CN/enterprise-dns-configuration.zh-CN.md). The per-Environment selection and scheduling proposals below are historical, not the current feature contract.

Implementation design (2026-10-13): see [DNS Profile detailed design and implementation plan](zh-CN/dns-profile-design-and-implementation-plan.zh-CN.md). It selects independent `config.dns`, deployment binding for the first release, immutable revisions and actual sandbox observations; it supersedes the illustrative configuration and implementation ordering in this research proposal.

Status: investigation and design only; no runtime changes. Investigated 2026-10-10. Local SDK is pinned to `@alibaba-group/opensandbox@0.1.11`; upstream sources below are `main` snapshots, not proof of the version deployed on an enterprise VM.

Ownership update: the later [network-policy ownership assessment](sandbox-network-policy-ownership-assessment.md) recommends provider-administered native network policies, with OMA binding/admission/readback, for self-hosted deployments. Its responsibility model supersedes this document's proposal to compile Environment allowed_hosts into provider rules. The DNS technical findings, deployment-level MVP and acceptance considerations below remain relevant.

## Confirmed integration gaps

OMA's [`OpenSandboxSdkClient.create`](../apps/sandbox-worker/src/opensandbox-session-runner.ts) sends image, timeout, metadata and connection configuration. It does not send Environment networking, `networkPolicy` or DNS settings. Its facade accepts only session/environment identifiers and generation. Existing Environment controls therefore cannot configure this provider today.

The installed official SDK exposes `SandboxCreateOptions.networkPolicy`, `env` and `extensions`, but has no first-class DNS resolver field. `Sandbox.create` serializes networkPolicy and supplies an explicit deny default when a policy is present. Sources: local `node_modules/.pnpm/@alibaba-group+opensandbox@0.1.11/node_modules/@alibaba-group/opensandbox/src/sandbox.ts:120,406`, `src/models/sandboxes.ts:53` and [`apps/sandbox-worker/package.json`](../apps/sandbox-worker/package.json).

Do not interpret an SDK feature as server support. Server and egress image must be pinned and tested as a pair.

## Upstream can enforce egress, but per-request DNS has a gap

The official [Docker provisioning source](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/docker/docker_service.py) splits request environment variables into sandbox and egress-sidecar variables. A supplied network policy creates the sidecar; the application shares its network namespace and drops NET_ADMIN. Egress variables without a network policy are ignored.

The [Docker networking implementation](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/docker/networking.py) requires an egress image and rejects host mode and user-defined networks with per-sandbox network policies. For this proposal use Linux Docker `network_mode = "bridge"`. Do not switch to host networking to fix DNS.

The [DNS proxy implementation](https://github.com/opensandbox-group/OpenSandbox/blob/main/components/egress/pkg/dnsproxy/proxy.go) supports an explicit `OPENSANDBOX_EGRESS_DNS_UPSTREAM` containing literal IP addresses with optional ports. Without that variable it discovers `/etc/resolv.conf`; failed discovery can fall back to `8.8.8.8`. Its upstream list is sequential failover, not domain-based split DNS: NXDOMAIN is final, so putting public then corporate resolvers in the list does not implement split DNS.

**However, the [server variable allowlist](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/constants.py) currently includes `OPENSANDBOX_EGRESS_DNS_UPSTREAM_TIMEOUT` but excludes `OPENSANDBOX_EGRESS_DNS_UPSTREAM`. The [split helper](https://github.com/opensandbox-group/OpenSandbox/blob/main/server/opensandbox_server/services/helpers.py) rejects unlisted egress variables. Therefore setting `create.env.OPENSANDBOX_EGRESS_DNS_UPSTREAM` is not a supported end-to-end solution in this observed source snapshot.** Verify the exact deployed release; either extend its server or configure its execution-network resolver outside the create API.

The [official egress architecture](https://open-sandbox.ai/architecture/network/egress) distinguishes DNS filtering from `dns+nft` packet enforcement. Limited environments should require verified `dns+nft`, not merely successful DNS filtering. Test the actual enforcement state; requested mode alone cannot certify it. IPv6 and service-mesh compatibility require separate validation.

The [policy implementation](https://github.com/opensandbox-group/OpenSandbox/blob/main/components/egress/pkg/policy/policy.go) uses explicit defaults and first-match domain rules. `*.example.com` excludes the apex `example.com`. Current code accepts IP/CIDR while SDK comments and lifecycle specification still describe them as unsupported. The [lifecycle specification](https://github.com/opensandbox-group/OpenSandbox/blob/main/specs/sandbox-lifecycle.yml) also conflicts with current sidecar code over empty policy startup behavior. Avoid ambiguous empty/null policy and defer IP/CIDR features until deployed-version integration tests establish their semantics.

## Proposed OMA configuration

Keep access authorization and name resolution separate within the existing Environment Networking panel. Add an optional **DNS profile** selector below unrestricted/limited. Profiles are administrator-managed infrastructure records, not arbitrary resolver inputs that an agent can supply.

Proposed Environment JSON, not an existing API:

```json
{
  "networking": {
    "type": "limited",
    "allowed_hosts": ["git.corp.example", "artifacts.corp.example"],
    "allow_mcp_servers": true,
    "allow_package_managers": false,
    "dns_profile_id": "dns_corp_default"
  }
}
```

Proposed admin-managed profile, not an existing API:

```json
{
  "id": "dns_corp_default",
  "revision": 1,
  "resolver_endpoints": ["10.20.0.53:53", "10.20.0.54:53"],
  "healthcheck_fqdn": "dns-health.corp.example",
  "failure_policy": "fail_closed",
  "provider_bindings": {
    "opensandbox": {"deployment_pool": "corp-docker-a"}
  }
}
```

Resolver endpoints must be reachable from the **OpenSandbox execution network**, which may be elsewhere than main-node or the OMA worker. Reject host-loopback endpoints unless explicitly provided by a deployment integration. Use FQDNs initially; short-hostname search suffix support requires a tested libc/container DNS configuration mechanism and should not be silently simulated by allowlist expansion.

The profile does not grant access to corporate domains. A resolver may answer a name while the environment policy still forbids that name/connection.

## Two feasible implementation stages

### Stage 1: one approved DNS profile per deployment pool

Configure the Docker execution deployment's DNS discovery path to an administrator-controlled, sandbox-reachable enterprise resolver or conditional forwarder. Let the sidecar discover that resolver through its own generated `/etc/resolv.conf`; do not mount the OMA main-node resolver file. Configure conditional forwarding in that managed service if enterprise DNS cannot resolve all approved public services. Do not rely on a corporate/public ordered resolver list.

Environment's profile ID selects a compatible worker/deployment pool and pins the admin profile revision. Advertise DNS and egress capabilities from workers. Refuse a requested profile or limited policy if the worker cannot honor it. Current scheduler fields need explicit extension; this is a design, not available behavior.

For the smallest first release, reuse OMA's existing Environment-to-worker runtime binding: dedicate a worker/OpenSandbox deployment to a DNS profile and validate the selected Environment profile against that worker's advertised profile ID/revision. A shared Docker daemon only has one deployment-level DNS default; separate OMA worker processes alone do not create independent DNS profiles. Multiple profiles on the same execution infrastructure need genuinely distinct provider/Docker deployments, or Stage 2 per-sandbox support. General pool scheduling is not required for this first slice.

This stage avoids an upstream server fork for DNS fields, but supports profile granularity only at deployment/pool level. Prevent public fallback with validated sidecar discovery plus perimeter rules that block unapproved DNS destinations; test startup with a broken/missing resolver file. Where the runtime can silently downgrade enforcement, refuse readiness or use a verified fail-closed provider build.

### Stage 2: native per-sandbox profile binding

Extend the OpenSandbox server with an administrator-owned profile registry/binding, ideally contribute upstream. The create request carries an approved profile reference; server resolves it to sidecar upstream configuration and container DNS/search settings. Alternatively narrowly permit the upstream env key in the server and let a trusted OMA worker inject validated endpoints; do not expose unrestricted env pass-through to Environment users. The latter is smaller but still requires server changes and admin trust controls.

For limited networking compile an explicit policy:

```json
{
  "defaultAction": "deny",
  "egress": [
    {"action": "allow", "target": "git.corp.example"},
    {"action": "allow", "target": "artifacts.corp.example"}
  ]
}
```

For unrestricted networking with a DNS profile, send `{ "defaultAction": "allow", "egress": [] }` so the sidecar exists for DNS handling. Omitted policy does not create the required enforcement/resolution component. Keep missing DNS profile backward-compatible initially; new on-premise deployments can require an approved installation default.

## Effective policy and control-plane traffic

Compile a session policy from the Environment, referenced agent MCP URLs and an administrator-approved package registry list. `allow_mcp_servers=true` adds approved, session-relevant MCP hostnames, not arbitrary discovered external domains. `allow_package_managers=true` adds configured registry/mirror hosts and validated redirect/CDN dependencies, not the entire internet. A false flag means no automatic grant; explicit allowed_hosts may still permit the same host. Audit every derived grant and distinguish literal FQDN from wildcard syntax; current OMA suffix matching must not be translated as exact matching without a compatibility decision.

OMA's in-process web_fetch/MCP/provider calls occur on the control plane, outside OpenSandbox. A sidecar only controls processes inside its namespace. Reuse effective policy for those paths, validate web_fetch redirect destinations, and supply an appropriate enterprise DNS path to the control plane separately. Do not claim Environment protection over these calls after implementing only sandbox egress.

Carry immutable effective network policy, DNS profile ID/revision and a policy hash from main-node to remote sandbox creation work. Record these in the execution handle and sandbox metadata. Reuse a sandbox only if its pinned policy/profile matches; changing profiles should require a new generation unless a separately tested update mechanism exists.

## Acceptance and rollout

1. Verify deployed server and egress image digests, bridge mode, runtime capabilities, profile reachability and actual `dns+nft` status before accepting limited environments.
2. Resolve and connect to an allowed private FQDN; resolve an allowed public service through the approved resolver. Test UDP and TCP DNS behavior, CNAME chains and TTL changes.
3. Deny an unlisted domain, direct destination IP, external port-53 resolver, DoT and relevant DoH bypasses. Include IPv6. Test broad nameserver IP exemptions so non-DNS access to the DNS server does not unintentionally become an internal service bypass.
4. Test corporate NXDOMAIN and complete resolver outage. Capture resolver traffic to demonstrate that private names never reach public DNS and no fallback opens connectivity.
5. Test explicit/wildcard/apex behavior, MCP flags, registry flags, redirects and shared-IP implications. DNS-derived IP sets are not port-specific or TLS-hostname isolation; stronger service boundaries require an approved proxy or network policy beyond this model.
6. Test worker restart, sandbox reconnect, duplicate create work and profile revision changes. A mismatched profile must not silently reuse an existing sandbox.
7. Record profile revision, effective policy hash, provider digests, enforcement state and structured failure reason. Distinguish policy-denied DNS from upstream failure and connection denial.

No deployed container, resolver or network policy was measured in this investigation. These are rollout requirements, not passed tests.
