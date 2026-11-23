# Film 01 — Session recovery

This production pack creates the first OMA Showcase film.

- Title: `The process stopped. The Session did not disappear.`
- Runtime: 75 seconds
- Audience: platform engineers and technical decision-makers evaluating an on-premise agent runtime
- Promise: after `main-node` restarts, OMA reconciles an interrupted turn into a consistent idle Session. The operator then explicitly continues the same Session.

## Recording prerequisites

1. A dedicated demo OMA deployment using `main-node`, a database, Console, and a configured model.
2. A synthetic Open Atlas dataset and a dedicated Slack demo channel.
3. A prepared Session whose Agent has begun the order-risk investigation.
4. A repeatable process-stop command and restart command for the demo deployment.
5. A clean Console layout showing the Session timeline and Event Log.

## Truth rules

- Record one real interruption and restart. Do not animate an invented recovery result.
- Show the Session reaching idle after recovery before the operator selects Continue.
- Do not imply that the interrupted model request resumes automatically.
- Use only synthetic records, placeholder identities, and demo credentials.
- If waiting time is shortened in editing, add a visible time-compression label.

## Outputs

- `final-1080p.mp4` — 1920×1080, H.264, 24 or 30 fps.
- `final-short.mp4` — a 30–45 second mobile cut.
- English and Chinese captions from the `.srt` files in this directory.
- A 16:9 still frame for the `/videos/` page.
