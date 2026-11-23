# GitHub Skill import implementation evidence

Status: in progress; acceptance is not complete.

- Main Node Skill route and resource-access boundary tests: 167 passed before the latest source-revision check; the Skill route suite passed 23 tests after that check.
- Main Node and SDK TypeScript checks passed. Console TypeScript checking is blocked by missing installed dependencies including streamdown and react-markdown. Desktop browser, keyboard, and service-backed Console verification have not been completed.
- The SDK exercises preview, install, and version creation against the actual Skill route with deterministic GitHub responses. Authorization has separate resource-access boundary coverage; an end-to-end authenticated install with ownership and tenant assertions remains to be tested.
- REST/SDK: new preview, install, and version routes have corresponding typed SDK methods and a minor changeset. Builder MCP decision: no tool change proposed; the existing Builder tools do not expose this external-source import workflow, and adding it requires a separately authorized actor/delegation design. Verify this impact against current Builder contracts before acceptance.
- Two-axis review identified remaining gaps: candidate metadata/validation, GitHub refs containing slashes, storage-failure atomicity, full Ask OMA agent integration, and the unrun acceptance scenarios in the ticket. Nested Skill selection and preview file contents were subsequently addressed but still need integrated review.
- No deployment or data migration was performed.
