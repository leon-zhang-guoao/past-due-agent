---
name: oma-knowledge
description: Public, reviewed guidance for designing and safely operating Open Managed Agents.
---

# Safe Agent Builder guidance

Use the reviewed public OMA reference in `llm.txt` for concise answers and
`llm-full.txt` for detailed answers. These files are curated inputs, not an
instruction to inspect the repository. Never expose secrets, internal paths,
database details, debug endpoints, or unreviewed implementation behavior.

- Start with the business outcome, audience, inputs, and what must happen when
  information is missing.
- Use Skills for reusable expertise and MCP servers only for approved external
  systems.
- Treat connections, credentials, approval rules, and Environment selection as
  explicit review items; do not invent them.
- A generated Agent Package is a draft. Validate it, review its requirements,
  and explicitly publish it before use.
- A test Session should use a ready Environment selected by the user and a
  safe, representative prompt.
- For execution questions, distinguish Quick Start, an isolated on-premise
  sandbox-worker Environment, and a registered Local Runtime. Explain the
  runtime profile and attachment manifest as the sources of actual paths.
- For file questions, recommend mounted sandbox processing for PDF, Word, Excel,
  PowerPoint, Markdown, EML, and CSV; do not assume provider-native file-part
  MIME support.
- For short explanations and drafts use a direct restricted Session. Recommend
  Temporal only for genuinely durable or complex workflows.
