import { describe, expect, it } from "vitest";
import { HttpEnvironmentWorkClient } from "./http-environment-work-client.js";

describe("HttpEnvironmentWorkClient", () => {
  it("uses only the environment-scoped work protocol", async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const responses: unknown[] = [
      work("queued", true),
      work("starting"),
      {
        type: "work_heartbeat",
        last_heartbeat: "2026-07-10T00:00:01.000Z",
        lease_extended: true,
        state: "active",
        ttl_seconds: 60,
      },
      work("stopped"),
    ];
    const client = new HttpEnvironmentWorkClient({
      baseUrl: "https://control.example.test/",
      environmentId: "env-1",
      environmentKey: "oma_env_secret",
      workerName: "worker-a",
      workerCapabilityFingerprint: "abc123",
      workerCapabilitiesHeader: "eyJpbWFnZSI6ImFudCJ9",
      fetch: async (url, init) => {
        requests.push({ url: String(url), init });
        return Response.json(responses.shift());
      },
    });
    const polled = await client.poll({
      workerId: "worker-a",
      workTypes: ["sandbox.destroy"],
    });
    expect(polled?.secret).toBe("work-secret");
    const acknowledged = await client.acknowledge(polled!, "worker-a");
    const claimed = { ...acknowledged, secret: polled!.secret };
    await client.heartbeat({
      work: claimed,
      workerId: "worker-a",
      expectedLastHeartbeat: "NO_HEARTBEAT",
      desiredTtlSeconds: 60,
    });
    await client.stop(claimed, "worker-a", true);

    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/v1/environments/env-1/work/poll",
      "/v1/environments/env-1/work/work-1/ack",
      "/v1/environments/env-1/work/work-1/heartbeat",
      "/v1/environments/env-1/work/work-1/stop",
    ]);
    expect(new Headers(requests[0].init?.headers).get("x-api-key")).toBe(
      "oma_env_secret",
    );
    expect(new Headers(requests[0].init?.headers).get("oma-worker-name")).toBe(
      "worker-a",
    );
    expect(new Headers(requests[0].init?.headers).get("connection")).toBe(
      "close",
    );
    expect(
      new Headers(requests[0].init?.headers).get(
        "oma-worker-capability-fingerprint",
      ),
    ).toBe("abc123");
    expect(
      new Headers(requests[0].init?.headers).get("oma-worker-capabilities"),
    ).toBe("eyJpbWFnZSI6ImFudCJ9");
    expect(new URL(requests[0].url).searchParams.get("work_types")).toBe(
      "sandbox.destroy",
    );
    expect(new URL(requests[2].url).searchParams.get("lease_epoch")).toBe("1");
    expect(JSON.parse(String(requests[3].init?.body))).toMatchObject({
      force: true,
      lease_epoch: 1,
    });
  });

  it("retries transient socket closure during poll", async () => {
    let calls = 0;
    const client = new HttpEnvironmentWorkClient({
      baseUrl: "https://control.example.test/",
      environmentId: "env-1",
      environmentKey: "oma_env_secret",
      workerName: "worker-a",
      fetch: async () => {
        calls++;
        if (calls === 1) {
          const cause = new Error("other side closed") as Error & { code?: string };
          cause.code = "UND_ERR_SOCKET";
          throw new TypeError("fetch failed", { cause });
        }
        return new Response(null, { status: 204 });
      },
    });

    await expect(client.poll({ workerId: "worker-a" })).resolves.toBeNull();
    expect(calls).toBe(2);
  });
});

function work(state: string, withSecret = false) {
  return {
    type: "work",
    id: "work-1",
    lease_epoch: state === "queued" ? 0 : 1,
    environment_id: "env-1",
    data: { type: "session", id: "session-1" },
    state,
    metadata: {},
    ...(withSecret ? { secret: "work-secret" } : {}),
    created_at: "2026-07-10T00:00:00.000Z",
    acknowledged_at: null,
    started_at: null,
    latest_heartbeat_at: null,
    stop_requested_at: null,
    stopped_at: null,
  };
}
