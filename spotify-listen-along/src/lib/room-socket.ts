// WebSocket connection to a room: typed send/receive, reconnect with backoff,
// and a ping/pong clock-offset estimate so the client can read the room's clock.

import type { ClientMsg, ServerMsg } from "../../shared/protocol";

export type SocketStatus = "connecting" | "open" | "reconnecting" | "closed";

interface Sample {
  offset: number;
  rtt: number;
}

export class RoomSocket {
  private ws: WebSocket | null = null;
  private closedByUs = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private samples: Sample[] = [];
  /** serverClock - localClock, in ms. */
  private offset = 0;

  constructor(
    private readonly slug: string,
    private readonly onMessage: (msg: ServerMsg) => void,
    private readonly onStatus: (status: SocketStatus) => void,
  ) {}

  /** The room's clock, estimated locally. */
  readonly now = (): number => Date.now() + this.offset;

  connect(): void {
    this.closedByUs = false;
    this.onStatus(this.attempt === 0 ? "connecting" : "reconnecting");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/rooms/${encodeURIComponent(this.slug)}/ws`);
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.attempt = 0;
      this.onStatus("open");
      // A short burst of pings for a quick estimate, then a slow trickle to track drift.
      for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 150);
      this.pingTimer = setInterval(() => this.ping(), 30_000);
    });

    ws.addEventListener("message", (e) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(e.data as string) as ServerMsg;
      } catch {
        return;
      }
      if (msg.type === "pong") return this.onPong(msg.t0, msg.serverNow);
      // Until pings land, seed the offset from any server timestamp.
      if ((msg.type === "snapshot" || msg.type === "nowPlaying") && this.samples.length === 0) {
        this.offset = msg.serverNow - Date.now();
      }
      this.onMessage(msg);
    });

    ws.addEventListener("close", () => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closedByUs) return this.onStatus("closed");
      const delay = Math.min(30_000, 500 * 2 ** this.attempt++) * (0.75 + Math.random() * 0.5);
      this.onStatus("reconnecting");
      this.retryTimer = setTimeout(() => this.connect(), delay);
    });
  }

  send(msg: ClientMsg): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  close(): void {
    this.closedByUs = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    this.ws?.close(1000, "leaving");
    this.ws = null;
  }

  private ping(): void {
    this.send({ type: "ping", t0: Date.now() });
  }

  private onPong(t0: number, serverNow: number): void {
    const rtt = Date.now() - t0;
    this.samples = [...this.samples, { offset: serverNow - (t0 + rtt / 2), rtt }].slice(-8);
    // The lowest-latency sample has the least uncertainty.
    this.offset = this.samples.reduce((best, s) => (s.rtt < best.rtt ? s : best)).offset;
  }
}
