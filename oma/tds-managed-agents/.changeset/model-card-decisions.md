---
"@openma/sdk": minor
---

Configure Decisions capability and read separate Decisions probe results on Model Cards.

Probe results now type the existing unsupported-provider response as `ok: null`. Use `probe.ok === true` when a boolean is required.
