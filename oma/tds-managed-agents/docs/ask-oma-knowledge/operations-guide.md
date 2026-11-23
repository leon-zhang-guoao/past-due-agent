# OMA On-Premise Operations Guide

## Main Node and sandbox workers

Main Node is the control plane. In external execution mode, an environment-
scoped sandbox-worker polls durable work, acknowledges a lease, provisions or
attaches the provider sandbox, executes approved operations, heartbeats the
lease, and releases it when the Session becomes idle. OpenShell and OpenSandbox
are worker-side provider adapters.

The worker runtime profile reports the provider, image/policy identity, actual
home/work/Skills directories, and supported operations. Runtime bindings use a
capability fingerprint so an incompatible worker cannot silently take over an
Environment. Reset a binding only after aligning the worker deployment.

Heartbeat freshness is control-plane liveness evidence. A stale record means
that Main Node has not received a valid heartbeat within the configured window;
it does not by itself prove the systemd/container process is dead. Inspect the
worker supervisor and Main Node work/lease events together.

## Interrupt and recovery

Interrupt requests cancellation of the active turn. The control plane fences
the lease and the worker propagates cancellation to the running sandbox
operation. Reclaimed leases cannot checkpoint or release a replacement owned
by another worker. A Session event log remains the source of truth during
restart and recovery.

## Safe operations

Use TLS and environment-scoped worker credentials. Keep worker image, policy,
runtime provider, and configuration aligned. Do not treat a fixed path as a
portable contract; use the profile supplied by the worker. Investigate errors
with timestamps, work IDs, lease epochs, worker heartbeats, and model spans.
