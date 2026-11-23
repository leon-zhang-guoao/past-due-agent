import type { HarnessRuntimeConfig, ToolConfig } from "@open-managed-agents/shared";

/**
 * Read-only OMA-owned templates used by standard-scenario Plans. A template
 * is a blueprint, never a shared long-lived Agent: each Eval Run creates its
 * own temporary Agent and freezes this descriptor in its evidence.
 */
export type BuiltinScenarioTemplate = {
  id: string;
  version: number;
  digest: string;
  label: string;
  case_ids: string[];
  agent: {
    model: string;
    harness: string;
    system: string;
    tools?: ToolConfig[];
    harness_config?: Record<string, HarnessRuntimeConfig>;
  };
  skills: Array<{ id: string; required: boolean }>;
  fixtures: Array<{ id: string; ownership: "scenario_owned" }>;
};

export const BUILTIN_SCENARIO_TEMPLATES: BuiltinScenarioTemplate[] = [{
  id: "builtin.managed-action-interactions",
  version: 2,
  digest: "sha256:oma-managed-action-interactions-template-v2",
  label: "Managed Action Interactions",
  case_ids: [
    "managed-action-structured-renderer",
    "managed-action-conditional-form",
    "managed-action-evidence-form",
    "managed-action-invalid-spec-fallback",
    "managed-action-portable-fallback",
    "managed-action-unknown-renderer",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "default",
    system: "You are executing a controlled OMA managed-action conformance scenario. For each user request, call exactly the named custom tool once with the requested request_id. Do not call other tools. Wait for the supplied external result, then reply only with the required completion marker.",
    tools: [
      {
        type: "custom",
        name: "request_structured_decision",
        description: "Request a controlled external decision for evaluation.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
        interaction: {
          renderer: {
            id: "com.json-render.ui",
            version: "1.0.0",
            mode: "form",
            payload: {
              spec: {
                root: "root",
                elements: {
                  root: { type: "Stack", props: { gap: "md" }, children: ["reason"] },
                  reason: { type: "Textarea", props: { value: { $bindState: "/form/reason" }, placeholder: "Explain the decision" }, children: [] },
                },
              },
              initial_state: { form: { reason: "" } },
            },
            fallback_markdown: "Provide the decision result as plain text or JSON.",
          },
        },
      },
      {
        type: "custom",
        name: "request_conditional_approval",
        description: "Request a decision with fields that appear when escalation is selected.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
        interaction: {
          renderer: {
            id: "com.json-render.ui",
            version: "1.0.0",
            mode: "form",
            payload: {
              spec: {
                root: "root",
                elements: {
                  root: { type: "Stack", props: { gap: "md" }, children: ["decision", "escalate", "escalation_reason"] },
                  decision: { type: "Select", props: { value: { $bindState: "/form/decision" }, options: [{ label: "Approve", value: "approve" }, { label: "Reject", value: "reject" }] }, children: [] },
                  escalate: { type: "Checkbox", props: { checked: { $bindState: "/form/escalate" }, label: "Escalate to an owner" }, children: [] },
                  escalation_reason: { type: "Textarea", props: { value: { $bindState: "/form/escalation_reason" }, placeholder: "Explain the escalation" }, visible: { $state: "/form/escalate" }, children: [] },
                },
              },
              initial_state: { form: { decision: "approve", escalate: false, escalation_reason: "" } },
            },
            fallback_markdown: "Provide the approval decision and escalation reason as plain text or JSON.",
          },
        },
      },
      {
        type: "custom",
        name: "request_evidence_review",
        description: "Request a decision after showing read-only evidence and a structured review form.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
        interaction: {
          renderer: {
            id: "com.json-render.ui",
            version: "1.0.0",
            mode: "form",
            payload: {
              spec: {
                root: "root",
                elements: {
                  root: { type: "Stack", props: { gap: "md" }, children: ["evidence", "classification", "notes"] },
                  evidence: { type: "Text", props: { text: "Evidence: 3 of 5 controls passed; two controls require owner review.", tone: "muted" }, children: [] },
                  classification: { type: "Select", props: { value: { $bindState: "/form/classification" }, options: [{ label: "Accept", value: "accept" }, { label: "Needs review", value: "needs_review" }, { label: "Reject", value: "reject" }] }, children: [] },
                  notes: { type: "Textarea", props: { value: { $bindState: "/form/notes" }, placeholder: "Record the review rationale" }, children: [] },
                },
              },
              initial_state: { form: { classification: "needs_review", notes: "" } },
            },
            fallback_markdown: "Review the evidence and provide a classification and rationale.",
          },
        },
      },
      {
        type: "custom",
        name: "request_invalid_json_render",
        description: "Request a decision with an intentionally invalid Json-render payload.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
        interaction: {
          renderer: {
            id: "com.json-render.ui",
            version: "1.0.0",
            mode: "form",
            payload: { spec: { root: "root", elements: { root: { type: "UnknownComponent", props: {}, on: { press: { action: "submit" } } } } } },
            fallback_markdown: "This structured form is unavailable. Provide the decision as plain text or JSON.",
          },
        },
      },
      {
        type: "custom",
        name: "request_plain_decision",
        description: "Request a controlled portable decision for evaluation.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
      },
      {
        type: "custom",
        name: "request_unknown_renderer_decision",
        description: "Request a controlled decision with an adapter unavailable to the Console.",
        input_schema: {
          type: "object",
          properties: { request_id: { type: "string" } },
          required: ["request_id"],
          additionalProperties: false,
        },
        interaction: {
          renderer: {
            id: "org.example.unavailable-action-renderer",
            version: "1.0.0",
            mode: "form",
            payload: { schema: "controlled-evaluation" },
            fallback_markdown: "This renderer is intentionally unavailable. Provide the decision result as plain text or JSON.",
          },
        },
      },
    ],
  },
  skills: [],
  fixtures: [],
}, {
  id: "builtin.strands-hitl-continuation",
  version: 1,
  digest: "sha256:oma-strands-hitl-continuation-template-v1",
  label: "Strands HITL Continuation",
  case_ids: [
    "strands-hitl-allow-resume",
    "strands-hitl-deny-resume",
    "strands-multi-message-continuation",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "strands",
    system: "You are executing a controlled OMA Strands conformance scenario. Follow the user task exactly. When a shell command requires approval, wait for OMA's canonical confirmation, then report only the requested completion marker. Do not use tools that are not enabled.",
    tools: [{
      type: "agent_toolset_20260401",
      default_config: { enabled: false },
      configs: [{
        name: "bash",
        enabled: true,
        permission_policy: { type: "always_ask" },
      }],
    }],
  },
  skills: [],
  fixtures: [],
}, {
  id: "builtin.managed-agent-sandbox-repair",
  version: 2,
  digest: "sha256:oma-managed-agent-sandbox-repair-template-v2",
  label: "Managed Agent Sandbox Repair",
  case_ids: ["managed-agent-sandbox-repair"],
  agent: {
    model: "gpt-5.6-luna",
    harness: "strands",
    system: "You are executing a controlled OMA platform conformance scenario. Follow the user task exactly, use tools when required, and provide factual completion evidence.",
  },
  skills: [],
  fixtures: [{ id: "builtin.failing-test-workspace", ownership: "scenario_owned" }],
}, {
  id: "builtin.deepagents-delegation-e2e",
  version: 1,
  digest: "sha256:oma-deepagents-delegation-e2e-template-v1",
  label: "DeepAgents Delegation E2E",
  case_ids: [
    "deepagents-delegation-data-quality",
    "deepagents-delegation-policy",
    "deepagents-delegation-risk",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "deepagents",
    system: "You are executing a controlled OMA DeepAgents delegation conformance scenario. Use the native task delegation capability when requested. Keep child work in child threads and return a concise parent synthesis with the required evidence markers.",
  },
  skills: [],
  fixtures: [],
}, {
  id: "builtin.deepagents-event-sourced-state-e2e",
  version: 3,
  digest: "sha256:oma-deepagents-event-sourced-state-e2e-template-v3",
  label: "DeepAgents Event-Sourced State E2E",
  case_ids: [
    "deepagents-todos-cross-turn",
    "deepagents-hitl-allow",
    "deepagents-hitl-deny",
    "deepagents-todos-through-hitl",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "deepagents",
    system: "You are executing a controlled OMA DeepAgents conformance scenario. Follow each user instruction exactly. Use native write_todos when requested. For shell commands, use the native DeepAgents execute tool; OMA records that backend call as bash. When a command requires approval, wait for the canonical OMA confirmation and then report only observed results.",
    tools: [{
      type: "agent_toolset_20260401",
      default_config: { enabled: false },
      configs: [{
        name: "bash",
        enabled: true,
        permission_policy: { type: "always_ask" },
      }],
    }],
  },
  skills: [],
  fixtures: [],
}, {
  id: "builtin.memory-store-e2e",
  version: 1,
  digest: "sha256:oma-memory-store-e2e-template-v1",
  label: "Memory Store E2E",
  case_ids: [
    "memory-e2e-01-mount",
    "memory-e2e-02-write",
    "memory-e2e-03-cross-session",
    "memory-e2e-04-versioning",
    "memory-e2e-05-read-only",
    "memory-e2e-06-multiple-stores",
    "memory-e2e-07-delete-sync",
    "memory-e2e-08-failure-convergence",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "strands",
    system: "You are executing a controlled OMA Memory Store conformance scenario. Use standard file tools and the injected OMA_MEMORY_* environment variables. Never assume /mnt/memory. Follow the test task exactly and report only observed evidence.",
  },
  skills: [],
  fixtures: [],
}, {
  id: "builtin.deepagents-delegation-e2e",
  version: 3,
  digest: "sha256:oma-deepagents-delegation-e2e-template-v3",
  label: "DeepAgents Delegation E2E",
  case_ids: [
    "deepagents-delegation-supplier-cutover",
    "deepagents-delegation-incident-remediation",
    "deepagents-delegation-parallel-review",
    "deepagents-delegation-retry-after-controlled-timeout",
    "deepagents-delegation-multiturn-continuation",
  ],
  agent: {
    model: "gpt-5.6-luna",
    harness: "deepagents",
    system: "You are executing a controlled OMA DeepAgents delegation conformance scenario. Read the controlled attachment named in the user task. Use native task delegation to improve the review, deciding the number and scope of child tasks yourself. Keep child work in child threads. The Main thread must deliver only a concise coordinator-owned synthesis with the requested completion marker.",
  },
  skills: [],
  fixtures: [
    { id: "builtin.deepagents-supplier-cutover-brief", ownership: "scenario_owned" },
    { id: "builtin.deepagents-fulfillment-incident-pack", ownership: "scenario_owned" },
  ],
}];

export function builtinScenarioTemplateForCases(cases: unknown[]): BuiltinScenarioTemplate | undefined {
  const ids = new Set(cases.flatMap((item) => typeof item === "string" ? [item] : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" ? [(item as { id: string }).id] : []));
  return BUILTIN_SCENARIO_TEMPLATES.find((template) => template.case_ids.every((id) => ids.has(id)));
}
