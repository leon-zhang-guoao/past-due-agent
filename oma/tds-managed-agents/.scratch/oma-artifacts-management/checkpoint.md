# OMA Artifacts Management checkpoint

The [v1 spec](spec.md) is implemented on the integration branch
`codex/oma-artifacts-management`. All four implementation tickets are done.

- [01. Protect active collection](issues/01-protect-active-collection.md)
- [02. Save and find results](issues/02-save-and-find-results.md)
- [03. Download a Bundle as ZIP](issues/03-download-bundle-as-zip.md)
- [04. Preview built HTML](issues/04-preview-built-html.md)

Two-axis review found three behavior defects. The integrated fixes through
`c75891a` preserve Session visibility, restrict preview HTTP(S) navigation in
Chrome, and collect pending Bundles during manual Collect all, including
when an automatic scan is already running. See [review evidence](evidence.md).

On integrated revision `8e2dd78`, 33 focused Node tests passed with one opt-in
skip, 8 Console tests passed, and Node, Console, Worker, execution-plane, and
SDK typechecks plus SDK wire-type freshness passed. After the concurrency
fix at `c75891a`, the three focused collection and Artifact SDK suites passed
all 7 tests and Node typecheck passed. The review fix branch also verified the
same preview code in real Chrome against main-node. Unverified environments
and baseline failures are listed in the tickets and review evidence.

## 72-hour default verification

The working change passes all six tests in the Node worker/SDK artifact contract and output collection suites. The worker/SDK assertion verifies exactly 72 hours between collection and expiry. Main-node typecheck and diff whitespace checks pass.

| Path | Effect |
| --- | --- |
| Console, REST, SDK, Paperless | Existing expiry field and download contract. New Node-collected output uses the longer default when no explicit TTL is configured. No SDK or Builder MCP tool change. |
| Scheduled, background, and platform-owned work | Any caller of the same Node collection store gets the default. Incomplete transfer cleanup also uses the configured TTL. The expiry sweep cadence, source Session deletion behavior and published Paperless content are unaffected. |
| Agent configuration, delegation, evaluations, package tests, document extraction and local runtimes | No Agent version, Session snapshot, output selection or runtime capability changes. Only outputs written to this store get the default. Historical artifact records retain their stored expiry. |

No deployment or data migration.
