import { NativeConnection, Worker } from "@temporalio/worker";
import { WORKFLOW_TYPES, type WorkflowType } from "@open-managed-agents/workflow-engine";
import { createOmaWorkflowActivities } from "./activities/oma-session-activities.js";
import { OmaClient } from "./oma/oma-client.js";

const required = (name: string) => { const value = process.env[name]; if (!value) throw new Error(`${name} is required`); return value; };
const agentBindings = parseWorkflowAgentBindings(required("OMA_WORKFLOW_AGENT_BINDINGS"));
const connection = await NativeConnection.connect({ address: required("TEMPORAL_ADDRESS") });
const worker = await Worker.create({
  connection,
  namespace: process.env.TEMPORAL_NAMESPACE ?? "oma-poc",
  taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? "oma-agent-delivery-v1",
  workflowsPath: new URL("./workflows/index.ts", import.meta.url).pathname,
  activities: createOmaWorkflowActivities(new OmaClient({ baseUrl: required("OMA_BASE_URL"), apiKey: required("OMA_API_KEY"), environmentId: required("OMA_WORKFLOW_ENVIRONMENT_ID"), workflowServiceToken: required("OMA_WORKFLOW_SERVICE_TOKEN") }), agentBindings),
});
await worker.run();

function parseWorkflowAgentBindings(raw: string): Readonly<Record<WorkflowType, string>> {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error("OMA_WORKFLOW_AGENT_BINDINGS must be valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("OMA_WORKFLOW_AGENT_BINDINGS must be a JSON object");
  const bindings = parsed as Record<string, unknown>;
  for (const type of WORKFLOW_TYPES.filter((candidate) => candidate !== "evaluation-plan-v1" && candidate !== "ask-oma-read-v1" && candidate !== "agent-package-test-v1")) {
    if (typeof bindings[type] !== "string" || !/^agent[-_][A-Za-z0-9]+$/.test(bindings[type])) throw new Error(`OMA_WORKFLOW_AGENT_BINDINGS requires an OMA Agent ID for ${type}`);
  }
  return Object.fromEntries(WORKFLOW_TYPES.map((type) => [type, bindings[type]])) as Record<WorkflowType, string>;
}
