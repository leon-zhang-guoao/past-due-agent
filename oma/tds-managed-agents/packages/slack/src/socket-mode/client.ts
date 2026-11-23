import {
  buildSocketModeAck,
  parseSocketModeEvent,
  type RawSocketModeEnvelope,
  type SocketModeEvent,
} from "./protocol";

const CONNECTIONS_OPEN_URL = "https://slack.com/api/apps.connections.open";

export type SocketModeStatus =
  | "stopped"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface SocketModeWebSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: string | ArrayBuffer }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface SlackSocketModeClientOptions {
  appToken: string;
  fetchImpl?: typeof fetch;
  socketFactory: (url: string) => SocketModeWebSocket;
  onEvent: (event: SocketModeEvent) => Promise<void> | void;
  /** Metadata-only observation hook. Never contains Slack message content. */
  onEnvelope?: (observation: SocketModeEnvelopeObservation) => void;
  onStatus?: (status: SocketModeStatus, error?: string) => void;
  reconnectInitialMs?: number;
  reconnectMaxMs?: number;
}

export interface SocketModeEnvelopeObservation {
  envelopeType: string;
  envelopeId: string | null;
  parsed: boolean;
  eventType: string | null;
  deliveryId: string | null;
}

/**
 * One long-lived Socket Mode connection for one Slack App. The client owns
 * transport concerns only: opening the URL, ACKing envelopes, reconnecting,
 * and handing normalized events to the caller. It has no persistence or OMA
 * session knowledge, so it can be reused by the Node runtime and tests.
 */
export class SlackSocketModeClient {
  private readonly opts: Required<Pick<SlackSocketModeClientOptions, "fetchImpl" | "reconnectInitialMs" | "reconnectMaxMs">> & SlackSocketModeClientOptions;
  private socket: SocketModeWebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay: number;
  private stopped = true;
  private connecting = false;

  constructor(options: SlackSocketModeClientOptions) {
    this.opts = {
      fetchImpl: fetch,
      reconnectInitialMs: 1_000,
      reconnectMaxMs: 30_000,
      ...options,
    };
    this.reconnectDelay = this.opts.reconnectInitialMs;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.connecting = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.opts.onStatus?.("stopped");
  }

  private async connect(): Promise<void> {
    if (this.stopped || this.connecting) return;
    this.connecting = true;
    this.opts.onStatus?.(this.reconnectDelay === this.opts.reconnectInitialMs ? "connecting" : "reconnecting");
    try {
      const url = await openSocketUrl(this.opts.appToken, this.opts.fetchImpl);
      if (this.stopped) return;
      const socket = this.opts.socketFactory(url);
      this.socket = socket;
      socket.onopen = () => {
        this.connecting = false;
        this.reconnectDelay = this.opts.reconnectInitialMs;
        this.opts.onStatus?.("connected");
      };
      socket.onmessage = (message) => {
        void this.handleMessage(message.data).catch((error) => {
          this.opts.onStatus?.(
            "error",
            `Slack Socket Mode event handler failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
      };
      socket.onerror = () => {
        this.opts.onStatus?.("error", "Slack Socket Mode WebSocket error");
      };
      socket.onclose = () => {
        this.connecting = false;
        if (!this.stopped) this.scheduleReconnect();
      };
    } catch (error) {
      this.connecting = false;
      if (this.stopped) return;
      this.opts.onStatus?.("error", error instanceof Error ? error.message : String(error));
      this.scheduleReconnect();
    }
  }

  private async handleMessage(data: string | ArrayBuffer): Promise<void> {
    let envelope: RawSocketModeEnvelope;
    try {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      envelope = JSON.parse(text) as RawSocketModeEnvelope;
    } catch {
      this.opts.onStatus?.("error", "Slack Socket Mode sent invalid JSON");
      return;
    }

    const ack = buildSocketModeAck(envelope);
    if (ack && this.socket) this.socket.send(JSON.stringify(ack));

    const event = parseSocketModeEvent(envelope);
    this.opts.onEnvelope?.({
      envelopeType: envelope.type,
      envelopeId: typeof envelope.envelope_id === "string" ? envelope.envelope_id : null,
      parsed: event !== null,
      eventType: event?.event.eventType ?? null,
      deliveryId: event?.event.deliveryId ?? null,
    });
    if (event) await this.opts.onEvent(event);
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.opts.reconnectMaxMs);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }
}

export async function openSocketUrl(
  appToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl(CONNECTIONS_OPEN_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${appToken}` },
  });
  if (!response.ok) throw new Error(`Slack apps.connections.open failed: HTTP ${response.status}`);
  const body = (await response.json()) as { ok?: boolean; url?: string; error?: string };
  if (!body.ok || typeof body.url !== "string") {
    throw new Error(`Slack Socket Mode connection failed: ${body.error ?? "missing websocket url"}`);
  }
  return body.url;
}
