# Agent notification tool

`send_notification` is an opt-in OMA built-in tool for sharing a message or
session response through a workspace-managed SMTP, Slack, or Teams transport.
SMTP credentials and webhook URLs never enter the Agent, sandbox, or calling
application.

## Enable the tool

Create SMTP and webhook settings through `/v1/notification-settings`, then
enable the tool in the Agent configuration. It is confirmation-gated by
default. `always_allow` is permitted for email only when the Agent version
also declares its approved recipient domains.

```json
{
  "tools": [{
    "type": "agent_toolset_20260401",
    "configs": [{
      "name": "send_notification",
      "enabled": true,
      "permission_policy": { "type": "always_ask" }
    }]
  }]
}
```

The Agent receives only active transport names and opaque IDs. An email call
supplies `smtp_config_id` and `email_recipients`; Slack and Teams calls supply
an `endpoint_id`.

The tool description lists recent Agent replies with event sequences and short
previews. To send a particular reply, use `content_source: "previous_response"`
with its `response_event_seq`. OMA reads that saved response from the current
session and sends its original Markdown, including tables, through the same
email formatter as Share by Email and scheduler notifications. The sequence
pins the response across an `always_ask` confirmation.

For a request such as "send it again", use `content_source: "last_notification"`.
OMA follows the most recent successful `send_notification` call back to the
body that was actually sent, so an Agent's later delivery acknowledgement is
never used as the email body. Failed or unconfirmed calls are ignored. For new
content, use `content_source: "message"` and supply `message`; this remains the
default for existing callers. In saved-source modes, `message` is ignored.

## Permission policy

The tool is disabled by default. With `always_ask`, OMA pauses for a
`user.tool_confirmation` before delivery. With `always_allow`, email
recipients must match an approved domain:

```json
{ "notification_allowed_email_domains": ["example.com"] }
```

Without an approved domain, OMA rejects automatic email delivery. Scheduler
notifications remain separate: their transport, recipient, and run-outcome
settings belong to each schedule.

## SDK

`OpenMA.notificationSettings` manages the workspace settings, and
`OpenMA.sessions.share()` shares a completed response. Agent-originated
notifications occur through the configured tool during a session.
