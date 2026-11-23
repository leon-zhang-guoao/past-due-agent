import {
  SlackSocketModeClient,
  type SlackPublicationRepo,
  type SocketModeEvent,
  type SocketModeEnvelopeObservation,
  type SocketModeStatus,
  type SocketModeWebSocket,
} from "@open-managed-agents/slack";

export interface NodeSlackSocketModeManagerOptions {
  publications: SlackPublicationRepo;
  listLivePublicationIds: () => Promise<readonly string[]>;
  dispatch: (publicationId: string, event: SocketModeEvent) => Promise<void>;
  onEnvelope?: (publicationId: string, observation: SocketModeEnvelopeObservation) => void;
  onStatus?: (publicationId: string, status: SocketModeStatus, error?: string) => void;
  reconcileIntervalMs?: number;
}

/**
 * Owns Socket Mode connections for self-hosted Node deployments. Publications
 * are the unit of isolation: each publication has its own Slack App and,
 * consequently, its own encrypted xapp token and Socket Mode connection.
 */
export class NodeSlackSocketModeManager {
  private readonly clients = new Map<string, SlackSocketModeClient>();
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly opts: NodeSlackSocketModeManagerOptions) {
    this.intervalMs = opts.reconcileIntervalMs ?? 30_000;
  }

  async start(): Promise<void> {
    await this.reconcile();
    this.timer = setInterval(() => void this.reconcile(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const client of this.clients.values()) client.stop();
    this.clients.clear();
  }

  async reconcile(): Promise<void> {
    const liveIds = new Set(await this.opts.listLivePublicationIds());
    for (const [publicationId, client] of this.clients) {
      if (!liveIds.has(publicationId)) {
        client.stop();
        this.clients.delete(publicationId);
      }
    }
    for (const publicationId of liveIds) {
      if (this.clients.has(publicationId)) continue;
      await this.startPublication(publicationId);
    }
  }

  private async startPublication(publicationId: string): Promise<void> {
    const state = await this.opts.publications.getCredentialState(publicationId);
    if (state?.connectionMode !== "socket_mode" || !state.hasAppToken || !state.slackAppId) {
      return;
    }
    const appToken = await this.opts.publications.getAppToken(publicationId);
    if (!appToken) return;

    const client = new SlackSocketModeClient({
      appToken,
      socketFactory: createNodeSocket,
      onEvent: async (event) => {
        await this.opts.dispatch(publicationId, event);
      },
      onEnvelope: (observation) => this.opts.onEnvelope?.(publicationId, observation),
      onStatus: (status, error) => this.opts.onStatus?.(publicationId, status, error),
    });
    this.clients.set(publicationId, client);
    try {
      await client.start();
    } catch {
      // The client schedules retry after a failed connections.open call. Keep
      // it in the map so a reconcile does not create duplicate connections.
    }
  }
}

function createNodeSocket(url: string): SocketModeWebSocket {
  const raw = new WebSocket(url);
  const socket: SocketModeWebSocket = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    send(data) { raw.send(data); },
    close() { raw.close(); },
  };
  raw.addEventListener("open", () => socket.onopen?.());
  raw.addEventListener("message", (event) => socket.onmessage?.({ data: event.data }));
  raw.addEventListener("close", () => socket.onclose?.());
  raw.addEventListener("error", () => socket.onerror?.());
  return socket;
}
