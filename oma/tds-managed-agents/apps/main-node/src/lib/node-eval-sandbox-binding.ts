import type { SandboxFetcher } from "@open-managed-agents/evals-runner";
import type { SessionEvent } from "@open-managed-agents/shared";
import type {
  SessionRouter,
  SessionInitParams,
} from "@open-managed-agents/session-runtime";

export interface NodeEvalSandboxBindingDeps {
  router: SessionRouter;
  tenantId: string;
  environmentId: string;
  onEventAccepted?: (input: {
    tenantId: string;
    environmentId: string;
    sessionId: string;
    eventType: string;
  }) => Promise<unknown>;
}

/**
 * Adapts the evaluator's sandbox-worker wire contract to the on-prem
 * SessionRouter. The evaluator deliberately talks in terms of a small
 * internal fetcher so the same runner works with CF bindings and Node.
 */
export function createNodeEvalSandboxBinding(
  deps: NodeEvalSandboxBindingDeps,
): SandboxFetcher {
  return {
    fetch: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      const match = url.pathname.match(/^\/sessions\/([^/]+)\/(.+)$/);
      if (!match) return json({ error: "Not found" }, 404);

      const [, sessionId, operation] = match;
      if (!sessionId || !operation) return json({ error: "Not found" }, 404);

      try {
        switch (operation) {
          case "init":
            return await handleInit(deps, sessionId, request);
          case "event":
            return await handleEvent(deps, sessionId, request);
          case "full-status":
            return await handleFullStatus(deps, sessionId);
          case "status":
            return await handleStatus(deps, sessionId);
          case "events":
            return await handleEvents(deps, sessionId, url);
          case "exec":
            return await handleExec(deps, sessionId, request);
          default:
            return json({ error: "Not found" }, 404);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return json({ error: message }, 500);
      }
    },
  };
}

async function handleInit(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
  request: Request,
): Promise<Response> {
  const body = await readJson<Record<string, unknown>>(request);
  const params: SessionInitParams = {
    agentId: String(body.agent_id ?? ""),
    environmentId: String(body.environment_id ?? deps.environmentId),
    title: String(body.title ?? `eval ${sessionId}`),
    tenantId: String(body.tenant_id ?? deps.tenantId),
    vaultIds: Array.isArray(body.vault_ids)
      ? body.vault_ids.filter((value): value is string => typeof value === "string")
      : [],
  };
  await deps.router.init(sessionId, params);
  return new Response(null, { status: 204 });
}

async function handleEvent(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
  request: Request,
): Promise<Response> {
  const event = await readJson<SessionEvent>(request);
  if (!event || typeof event !== "object" || typeof event.type !== "string") {
    return json({ error: "event.type is required" }, 400);
  }
  const result = await deps.router.appendEvent(sessionId, event);
  if (result.status >= 400) {
    return new Response(result.body, {
      status: result.status,
      headers: { "content-type": "application/json" },
    });
  }
  await deps.onEventAccepted?.({
    tenantId: deps.tenantId,
    environmentId: deps.environmentId,
    sessionId,
    eventType: event.type,
  });
  return new Response(result.body, {
    status: result.status,
    headers: { "content-type": "application/json" },
  });
}

async function handleFullStatus(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
): Promise<Response> {
  const status = await deps.router.getFullStatus(sessionId);
  return status ? json(status) : json({ error: "Session not found" }, 404);
}

async function handleStatus(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
): Promise<Response> {
  const status = await deps.router.getFullStatus(sessionId);
  return status
    ? json({ status: status.status })
    : json({ error: "Session not found" }, 404);
}

async function handleEvents(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
  url: URL,
): Promise<Response> {
  const afterRaw = url.searchParams.get("after_seq");
  const limitRaw = url.searchParams.get("limit");
  const page = await deps.router.getEvents(sessionId, {
    afterSeq: afterRaw ? Number(afterRaw) : undefined,
    limit: limitRaw ? Number(limitRaw) : 100,
    order: url.searchParams.get("order") === "desc" ? "desc" : "asc",
  });
  return json(page);
}

async function handleExec(
  deps: NodeEvalSandboxBindingDeps,
  sessionId: string,
  request: Request,
): Promise<Response> {
  const body = await readJson<{ command?: string; timeout_ms?: number }>(request);
  if (!body.command) return json({ error: "command is required" }, 400);
  const result = await deps.router.exec(sessionId, {
    command: body.command,
    timeout_ms: body.timeout_ms,
  });
  return json(result);
}

async function readJson<T>(request: Request): Promise<T> {
  return (await request.json().catch(() => ({}))) as T;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}
