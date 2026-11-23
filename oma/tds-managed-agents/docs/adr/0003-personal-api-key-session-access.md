---
status: superseded
---

# Personal API Key ownership and Session access

> Superseded for enforced Node workspaces by independently role-authorized API
> keys. See [Workspace resource access rollout](../workspace-access-rollout.md).
> Creator identity fallback remains only for unassigned legacy keys during migration.

The current product formally defines its existing workspace-scoped API keys as `Personal API Key`. A Personal API Key is technically the principal that creates a Session, but the user who owns that key may access the resulting Session and send messages to it while remaining a member of the workspace. This is an ownership relationship, not user/API-key identity impersonation.

Application and Service API Keys are not part of this rule. They require distinct subject and ownership models before their Sessions receive authorization behavior; the user who creates such a key or registers an Application must not automatically inherit access to all resources created by it.
