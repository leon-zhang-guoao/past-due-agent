# Metabase 64 connector verification

Scope: the Console connector and Agent-bound MCP portions of tickets 10 and 11. Durable Task evidence still depends on ticket 03. This record covers the on-premise Node host.

## Impact

| Path | Effect and compatibility |
| --- | --- |
| Console and API | The Integrations page registers an instance URL through the existing MCP Registry POST. Endpoint metadata is private by default and may be shared explicitly. The OAuth callback uses the same MCP client as the normal probe. The public MCP proxy strips OMA authentication headers on the outbound request and removes upstream cookie and decoded compression headers from its response. |
| Agent, Vault and Sessions | The existing registry and Vault pickers carry the configured endpoint. New bindings selected from the registry start with a Metabase read allowlist. Published versions and existing Session snapshots keep their saved endpoints and policies. No storage or schema migration. |
| Builder and SDK | No tool change. The existing Builder connection recommendation path sees a registered Metabase endpoint through its ordinary visibility rules. The SDK's existing MCP registry and probe methods use unchanged inputs and responses. OAuth callback HTML is a browser flow, and the authenticated Session MCP proxy remains a protocol transport. |
| Platform-owned Agents, document extraction and integrations | No configuration or producer changes. Paperless MCP tests and the existing registry and probe tests cover neighboring behavior. |
| Packages, evaluations, delegation and local runtimes | Existing bindings and snapshots keep their current behavior. The public proxy header correction also applies to external runtimes using that transport. Dedicated live runtime tests were not run. |
| Scheduled and background work | No change to execution identity or lifecycle. The Node MCP binding does not automatically renew the OAuth access token on expiry. Unattended execution remains outside the verified scope. |

## Evidence

- Baseline commit: `e17a45f`. Verification used the Metabase connector working-tree changes and a fresh local SQLite database for OMA. Metabase OSS `v0.64.4.6` ran in the existing loopback Docker container.
- Browser: verified the workspace administrator sees Integrations → Metabase and the registered private endpoint. Console tests verify invalid URL rejection, private registration and duplicate preservation.
- OAuth: authorized in the browser against the changed Node host. The callback saved a Vault credential. The real Node MCP probe found 21 tools. Regression tests cover initialization, session ID forwarding and safe rendering of upstream errors.
- Published Agent Session: through the authenticated MCP proxy, discovered exactly the three permitted tools, listed databases and searched for Orders. A write call was rejected by the read-only Agent policy. A separate Session without the Vault received HTTP 403.
- Compressed responses: the pre-fix smoke call failed while decoding the forwarded gzip response. The same path completed after the proxy stripped the stale encoding and length. Regression coverage also checks that the proxy preserves the MCP session ID and drops OMA auth headers and upstream cookies.
- Content creation: a separately authorized Agent Session counted 18,760 rows in the built-in Sample Database Orders table. It created a Question (40) and Metric (41) from that query handle and a Dashboard (2) via MCP. These assets remain in the local Metabase test instance.
- These checks exercised the published Agent Session proxy directly. A full model-generated turn, token expiry and renewal, a non-admin Metabase account, and the target deployment environment were not verified.
- No remote deployment or data migration was performed.

## Build and regression checks

- Main-node and Console TypeScript checks passed. The Console production build passed with Vite bundle-size warnings.
- 24 targeted Node tests passed across OAuth, MCP proxy, registry, probe and Paperless. 44 targeted Console tests passed across Metabase, Catalog and the Agent form, including the read-only defaults in the finalized Metabase Agent draft.
- The full Console suite passed 226 of 229 tests. Its three failures in credential-update and Paperless document picker also reproduced on baseline `e17a45f`.
- The full Node suite passed 754 tests, skipped 14, and failed 33. All 33 failing cases reproduced on baseline `e17a45f`, including Session recovery, evaluation snapshots, resource access and legacy integration installation.

## Pilot deployment gate

Deploy a candidate with both main-node and Console updated. Verify that main-node and the browser can reach the Metabase Site URL, and that Metabase accepts the target OMA OAuth callback. Register the target endpoint, authorize a least-privilege Metabase account in a Vault, and repeat the Session query and policy checks against that instance. Full-suite baseline failures remain visible for the release gate. Long-running production use still needs token renewal and deployment-specific verification.

## On-premise OAuth renewal follow-up

Baseline `6aceee42` with the refresh changes in the working tree. The preceding pilot checks describe the earlier connector candidate.

| Path | Effect and compatibility |
| --- | --- |
| Console and integrations | The Vault list and edit dialog display the access-token expiry already returned by the Vault API. Historical credentials without a timestamp display “Unknown”. The Streamable HTTP probe refreshes a matching Vault OAuth credential after an upstream authentication rejection. |
| Agent execution, delegation, evaluations, scheduled work and local runtimes | The shared Node MCP binding applies the same refresh when these callers use a Session Vault OAuth credential for a Streamable HTTP endpoint. Agent configuration, published versions, Session snapshots, and resume inputs keep their existing formats. The refreshed tokens are written to the existing credential row. |
| Platform-owned Agents, document extraction, package publication and testing | No producer or snapshot contract changes. Paperless's reserved MCP connection, direct tokens, static credentials and legacy SSE do not enter the refresh path. A published package that invokes the shared Node binding with a qualifying Vault credential receives the same runtime behavior. |
| Credential storage and authorization | One Main-node process coalesces concurrent automatic exchanges and serializes them with the existing manual refresh and validation routes. The automatic write uses the current ciphertext and requires an active credential. No storage migration. The exchange lock is process-local. |
| REST, SDK and Builder MCP | Existing probe, Vault credential list and validation methods keep their request and response shapes. The existing typed SDK methods exercise the Node routes. Manual refresh and validation reject an archived credential using their existing credential-not-found response. The OAuth manual endpoint is part of the authorization flow, separate from SDK Vault validation. Builder MCP decision: no tool change. Refresh is part of credential use, with no additional Builder capability or inputs. |

The pre-fix repro produced a failed Console probe and returned 403 for both concurrent Agent calls. The regression fixture uses the actual Node routes, MCP client, SDK and SQLite credential adapter, with a stubbed external Metabase server. It checks refresh-token rotation, persistence of `expires_at`, secret redaction, retries through the proxy, scope denial, missing and rejected refresh tokens, archive during exchange, endpoint mismatch, and manual validation alongside automatic refresh. The Console component test renders the Vault list and credential edit dialog with known and missing expiry values.

Main-node and Console TypeScript checks passed. The targeted run passed 43 Node tests and one Console rendering test. The live Paperless Agent fixture was skipped. Docker was unavailable for a fresh Metabase run. This candidate has not been deployed and requires no data migration.
