# workflow-temporal-worker systemd deployment

This Worker is a separate on-prem process, like `sandbox-worker`. It is not
part of the `oma-server` container and it does not run an Agent Harness or a
Sandbox. It polls Temporal and calls OMA's public API to create and observe
individual Agent Sessions.

## Prerequisites

- Node.js 22+, pnpm, and this repository with dependencies installed.
- A running Temporal Frontend reachable on port 7233.
- Namespace `oma-poc` created in Temporal.
- A reachable OMA `main-node`, a dedicated POC account API key, an
  Environment, and a per-Workflow Agent-ID binding map for the POC.

## Install

```bash
sudo install -d -m 0750 /etc/oma/workflow-temporal-worker
sudo install -m 0600 apps/workflow-temporal-worker/workflow-temporal-worker.env.example \
  /etc/oma/workflow-temporal-worker/primary.env
sudoedit /etc/oma/workflow-temporal-worker/primary.env

sudo cp apps/workflow-temporal-worker/systemd/workflow-temporal-worker@.service \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now workflow-temporal-worker@primary
```

## Operate

```bash
sudo systemctl status workflow-temporal-worker@primary
sudo journalctl -fu workflow-temporal-worker@primary
sudo systemctl restart workflow-temporal-worker@primary
```

## Agent bindings

Set `OMA_WORKFLOW_AGENT_BINDINGS` in
`/etc/oma/workflow-temporal-worker/primary.env`. It must be a JSON map
with one OMA Agent ID (for example `agent-abc123`) for every currently deployed Workflow Type:

```env
OMA_WORKFLOW_AGENT_BINDINGS='{"agent-delivery-v1":"agent_delivery_poc","request-fulfillment-v1":"agent_request_fulfillment_poc","agent-research-brief-v1":"agent_research_brief_poc","agent-research-program-v1":"agent_research_program_poc"}'
```

The Worker validates this mapping at boot. Each Workflow resolves it in its
first Activity, so the selected Agent ID is recorded in Temporal History before
the first OMA Session is created. Changing the mapping affects future Runs only.

The `%i` instance name selects `/etc/oma/workflow-temporal-worker/%i.env`.
Use a distinct instance/env file when running more Worker processes. They may
share the same Temporal task queue; Temporal distributes tasks among them.
