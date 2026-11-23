# 09: Show Paperless files in the composer and sent messages

Category: enhancement
Status: ready-for-agent
Execution: in-progress
Blocked by: None
Spec: ../spec.md

## What to build

Keep the working Session resource mount, and add visible composer chips and durable per-message display metadata for Paperless files. New attachments are staged automatically; existing resources can be staged again. Removing a chip affects the next message only.

## Impact and compatibility

Console owns this display metadata; no new REST content block, SDK contract or Builder MCP tool is introduced. Existing local upload blocks and historical messages retain their rendering fallback. Paperless bytes, authorization, pinned versions, sandbox mounting and lifecycle remain under the existing Session binding. Internal Agents, extraction, packages, schedules, integrations, evaluations, delegation and local runtime contracts do not change. Presentation commands do not consume pending Paperless selections.

## Verification

Source review and git diff whitespace check completed. Direct Console typecheck cannot start because its TypeScript package is missing (MODULE_NOT_FOUND). Browser and runtime verification remain unrun; completion is not claimed. No deployment or migration occurred.
