import { describe, expect, it } from "vitest";
import { OpenMA } from "../../packages/sdk/src/index";

describe("OpenMA SDK notifications", () => {
  it("exposes workspace notification settings and session response sharing", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const oma = new OpenMA({
      apiKey: "oma-test",
      baseUrl: "https://api.example",
      fetch: async (input, init) => {
        const request = new Request(input, init);
        calls.push({ url: request.url, method: request.method, body: request.method === "GET" ? undefined : JSON.parse(await request.text()) });
        return Response.json(request.url.includes("/share") ? { shared: true } : { data: [] });
      },
    });

    await oma.notificationSettings.endpoints.list();
    await oma.sessions.share("sess_1", 42, {
      channel: "slack",
      endpoint_id: "ntf_release",
    });

    expect(calls).toEqual([
      { url: "https://api.example/v1/notification-settings/endpoints", method: "GET", body: undefined },
      {
        url: "https://api.example/v1/sessions/sess_1/events/42/share",
        method: "POST",
        body: { channel: "slack", endpoint_id: "ntf_release" },
      },
    ]);
  });
});
