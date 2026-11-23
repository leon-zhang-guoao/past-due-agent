# Paperless document resources and Session outputs

The on-premise Node integration uses the Paperless REST API v10. Local acceptance
used Paperless-ngx 3.4.1, a separate sandbox-worker and the official OpenSandbox
server. Enterprise DEV/UAT and Azure AD OIDC verification remain deployment gates.
See the [acceptance evidence](../.scratch/paperless-resource-integration/evidence.md).

## Configure the trusted connection

Set `OMA_PAPERLESS_ALLOWED_ORIGINS` on main-node to a comma-separated list of
approved origins, for example `https://paperless.internal`. Connections cannot
introduce another outbound host or a URL containing credentials, query or path.

Create an OMA Vault credential with `auth.type: static_bearer`, its Paperless API
token, and `mcp_server_url` equal to that approved origin. OMA sends the token as
Paperless's `Authorization: Token` header from the trusted server. It never mounts
the credential in the sandbox. Azure AD OIDC browser SSO does not supply this API
credential.

In **Paperless Connections**, create the connection, select the Vault credential,
describe its approved document scope and explicitly allow User Account/API Key
principals. Verify the connection before use. Health distinguishes document/task
access and publication permission. This first mode uses an approved Paperless
service identity; it does not provide per-user Paperless ACL parity. Limit that
identity's permissions in Paperless itself.

## Bind a concrete input

The Session **Resources** view provides paginated Paperless browsing, selection
across pages and a review list for each chosen document's concrete version and
file variant. Newly attached files also appear in the message composer; sending records their names, Paperless source and pinned versions in message display metadata. Removing a composer chip only omits it from that message display; it does not detach the Session resource. Existing attached files can be selected with **Use in next message**. The attachment menu links directly to this view. The typed SDK
`oma.paperlessConnections.searchDocuments` also supports paginated browsing.
Inspect a concrete version with `retrieveDocument`, then attach a resource containing `connection_id`, `document_id`, `version_id`,
`variant: original | archive` and the displayed `expected_checksum`.

```ts
const detail = await oma.paperlessConnections.retrieveDocument(connectionId, documentId, versionId);
const session = await oma.sessions.create({
  agent: { id: agentId },
  environment_id: environmentId,
  resources: [{
    type: "paperless_document", connection_id: connectionId,
    document_id: documentId, version_id: versionId, variant: "original",
    expected_checksum: detail.original.checksum,
  }],
});
```

The binding records provenance and checksum, rechecks authority and bytes before
mounting, and mounts a read-only file. Resume uses that fixed version or fails.
The current input limit is **4 MiB per document**, matching the worker batch-write
contract. A search hit alone grants no attachment or download right.

## Collect binary outputs

Use a sandbox image with Python 3 and enable `OMA_SESSION_OUTPUT_COLLECTION=1`
on the external worker. The Session outputs capability reports its declared path;
write final files there. OpenSandbox with workdir `/sandbox` reports
`/sandbox/outputs`. OpenShell and other workdirs may report another path.

OMA collects at normal turn completion and before ordinary teardown. Console
offers **Collect**, **Collect all** and **Retry all**; SDK offers
`sessions.outputs.collect` and `collectDirectory`. Downloads expose only completed,
hash-verified artifacts. Reports retain partial/failure details and explicit limits.

Main-node settings and defaults:

| Setting | Default |
| --- | --- |
| `SESSION_OUTPUTS_DIR` | `./data/session-outputs` |
| `OMA_SESSION_ARTIFACT_MAX_BYTES` | 33,554,432 bytes per file |
| `OMA_SESSION_OUTPUT_MAX_FILES` | 100 |
| `OMA_SESSION_OUTPUT_MAX_TOTAL_BYTES` | 268,435,456 bytes per collection |
| `OMA_SESSION_OUTPUT_COLLECTION_TIMEOUT_MS` | 120,000 ms |
| `OMA_SESSION_OUTPUT_RETRIES` | 1 |
| `OMA_SESSION_ARTIFACT_TTL_MS` | 259,200,000 ms (72 hours) |
| `OMA_SESSION_ARTIFACT_SWEEP_INTERVAL_MS` | 60,000 ms |

Give `SESSION_OUTPUTS_DIR` a managed storage volume for the intended staging
lifetime. Replicas serving these artifacts need access to the same output files.
Physical retention cleanup removes staging, including incomplete transfers; it
does not remove Paperless documents. Teardown waits at most ten seconds for
collection, including when joining an already active scan.

## Deliver files in the conversation

Upgrade main-node and the standalone sandbox worker together. Workspace collection
requires the worker to advertise `session_outputs_workspace=1` and
`sandbox.collect_output`. Keep `OMA_SESSION_OUTPUT_COLLECTION=1` on the
worker. Upgrade the Temporal workflow worker to use the built-in Workflow
declaration. The existing output directory remains available.

In Session outputs, choose **Automatic collection** for the current Session.
For the built-in Agent Delivery Workflow, set
`input.expected_artifact_paths` when calling `oma.workflowRuns.create`.
The executor receives those paths as requirements and its Session collects
them before completing the reply.

For a workflow that creates Sessions through the SDK, pass a policy with the
expected file paths:

```ts
await oma.sessions.create({
  agent: { id: agentId },
  environment_id: environmentId,
  metadata: {
    output_delivery: {
      mode: "declared",
      expected_paths: ["session/outputs/report.docx"],
    },
  },
});
```

In the default `directory` mode, OMA collects declared files and still scans
the worker's output directory. In `declared` mode OMA collects only the paths
from the workflow policy or the Agent's `declare_artifact` tool. In `manual`
mode OMA records candidates and declarations for the user to select.

The files icon beside a reply opens the candidates for that reply. Candidate
selection checks the recorded sandbox generation and file identity. To collect
a file by known path instead, choose **Sandbox workspace** in Session outputs,
or call `sessions.outputs.collect(sessionId, { scope: "workspace", relative_path })`
with a workspace-relative path. `response_seq` optionally selects an exact
candidate from `sessions.outputs.list(sessionId).deliveries`.
Use `attach_to_response_seq` to attach an explicitly entered workspace path
to a reply.

After collection, the reply card offers the authenticated OMA artifact download
and opens the existing Paperless publication form. Successful publications show
a Paperless document link even after the temporary OMA download expires.

## Publish a selected artifact

```ts
const publication = await oma.sessions.outputs.publish(session.id, {
  artifact_id: artifactId, connection_id: connectionId, mode: "create",
  title: "Reviewed result",
});
const current = await oma.sessions.outputs.retrievePublication(session.id, publication.id);
```

Only complete, unexpired artifacts from the authorized Session can start an
upload. Supported metadata includes title, tag IDs, document type ID and an object
mapping custom-field IDs to values. `mode: create` creates a new document; adding
a file version is explicitly unsupported.

An accepted upload is pending until the Paperless task succeeds and the downloaded
original's SHA-256 matches. Console shows progress and the resulting document link.
If the response was lost, use **Reconcile with Paperless** or `retrievePublication`.
OMA looks for a unique persisted upload marker, then verifies the task and original
bytes. Positive reconciliation remains available after staging expiry. Missing,
hidden, ambiguous or expired tasks remain explicitly unresolved; they never trigger
a blind re-upload. Only a confirmed failure allows explicit `retry: true`, and that
retry still requires unexpired bytes. Historical uncertain uploads without a marker
require operator investigation. Session/staging deletion never deletes a published
Paperless document.

## Optional Agent MCP discovery

Authorized, usable connections appear as managed catalog entries. An Agent may
bind the reserved internal URL shown by the catalog and allow/deny
`search_documents` and `get_document_metadata`. Node handles that URL internally;
it is not a hostname to deploy or fetch externally. The executing Agent's policy
and owner authority apply, including delegation. Tools return metadata only;
document bytes still require the separate Session resource binding above.

References: [Paperless REST API](https://docs.paperless-ngx.com/api/),
[configuration](https://docs.paperless-ngx.com/configuration/) and
[sandbox deployment](async-sandbox-linux-runbook.md).
