import type { ExperimentalFeature } from "./org-defaults.js";

/** Maps an OMA v1 request path to the experimental entitlement it requires.
 * Returns null for non-experimental resources. */
export function experimentalFeatureForPath(path: string): ExperimentalFeature | null {
  // Hono keeps the original request path when the v1 router is mounted, while
  // isolated router tests see the relative path. Support both forms.
  const relativePath = path.replace(/^\/v1(?=\/|$)/, "").replace(/^\/oma(?=\/|$)/, "");
  if (relativePath === "/workflow-runs/catalog") return "workflow_catalog";
  if (relativePath === "/workflow-runs" || relativePath.startsWith("/workflow-runs/")) return "workflow_runs";
  if (relativePath === "/evaluation-plans" || relativePath.startsWith("/evaluation-plans/")) return "evaluation_plans";
  if (relativePath === "/evals" || relativePath.startsWith("/evals/")) return "eval_runs";
  return null;
}
