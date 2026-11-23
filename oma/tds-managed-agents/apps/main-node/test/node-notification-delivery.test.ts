import { afterEach, describe, expect, it, vi } from "vitest";
import { NodeNotificationDeliveryService } from "../src/lib/node-notification-delivery.js";

afterEach(() => vi.unstubAllGlobals());

describe("NodeNotificationDeliveryService", () => {
  it("lists active workspace transports without exposing credentials", async () => {
    const delivery = new NodeNotificationDeliveryService({
      store: {
        listSmtp: vi.fn(async () => [
          { id: "smtp_active", name: "Primary", status: "active", host: "hidden" },
          { id: "smtp_paused", name: "Paused", status: "paused", host: "hidden" },
        ]),
        listEndpoints: vi.fn(async () => [
          { id: "slack_ops", name: "Ops", channel: "slack", status: "active" },
        ]),
      } as any,
    });

    await expect(delivery.listTransports("tenant_1")).resolves.toEqual({
      smtp: [{ id: "smtp_active", name: "Primary" }],
      endpoints: [{ id: "slack_ops", name: "Ops", channel: "slack" }],
    });
  });

  it("delivers an immediate Teams notification through a selected workspace endpoint", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const delivery = new NodeNotificationDeliveryService({
      store: {
        getEndpointDeliveryUrl: vi.fn(async () => ({
          channel: "teams", url: "https://teams.example/hook", mentionRecipients: [],
        })),
      } as any,
    });

    await expect(delivery.deliverImmediate({
      tenantId: "tenant_1", channel: "teams", endpointId: "teams_ops",
      subject: "Update", message: "Ready.",
    })).resolves.toEqual({ channel: "teams", destination_id: "teams_ops", delivered: true });
    expect(fetcher).toHaveBeenCalledWith("https://teams.example/hook", expect.objectContaining({ method: "POST" }));
  });

  it("resolves a bound Teams endpoint in the tenant and returns a receipt", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetcher);
    const store = {
      getEndpointDeliveryUrl: vi.fn(async (tenantId: string, endpointId: string) => {
        expect(tenantId).toBe("tenant_1");
        expect(endpointId).toBe("ntf_ops");
        return { channel: "teams", url: "https://teams.example/hook", mentionRecipients: [] };
      }),
    };
    const delivery = new NodeNotificationDeliveryService({ store: store as any });

    await expect(delivery.deliver({
      tenantId: "tenant_1",
      destination: { id: "ops", name: "Ops", channel: "teams", endpoint_id: "ntf_ops" },
      subject: "Run complete",
      message: "All checks passed.",
    })).resolves.toEqual({ channel: "teams", destination_id: "ops", delivered: true });

    expect(fetcher).toHaveBeenCalledWith("https://teams.example/hook", expect.objectContaining({ method: "POST" }));
  });

  it("refuses a stale or cross-channel endpoint before sending", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const delivery = new NodeNotificationDeliveryService({
      store: { getEndpointDeliveryUrl: vi.fn(async () => ({ channel: "slack", url: "https://hooks.example/x", mentionRecipients: [] })) } as any,
    });

    await expect(delivery.deliver({
      tenantId: "tenant_1",
      destination: { id: "ops", name: "Ops", channel: "teams", endpoint_id: "ntf_ops" },
      subject: "Run complete",
      message: "All checks passed.",
    })).rejects.toThrow("Notification destination is unavailable.");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
