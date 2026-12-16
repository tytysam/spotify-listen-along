// Keeps one listener's player locked to the room clock.
// - start(): user gesture → play the room's track at the room's position (+ learned start latency)
// - a drift loop measures the device and re-seeks via decideSync() (src/lib/sync.ts)
// - pauses/track changes made outside Listen Along disengage instead of fighting the user
// - one driving tab per browser profile (BroadcastChannel handoff)

import type { NowPlaying } from "../../shared/types";
import { describePlaybackError, getPlaybackState, pauseDevice, playOnDevice, seekDevice, SpotifyError, transferPlayback } from "./spotify";
import {
  CHECK_INTERVAL_MS,
  decideSync,
  END_GUARD_MS,
  INITIAL_START_LATENCY_MS,
  observeConnect,
  updateStartLatency,
  type Observation,
  type PlayerMode,
} from "./sync";
import type { WebPlayer } from "./web-player";

export type PlaybackStatus =
  | { kind: "off" }
  | { kind: "needs-start" }
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "in-sync"; driftMs: number }
  | { kind: "correcting"; driftMs: number }
  | { kind: "paused-outside"; reason: "paused" | "track" | "elsewhere" }
  | { kind: "other-tab" }
  | { kind: "error"; message: string };

export interface PlaybackTarget {
  mode: PlayerMode;
  deviceId: string;
  /** Present in browser mode: local SDK reads and seeks. */
  web: WebPlayer | null;
}

const sameTarget = (a: PlaybackTarget | null, b: PlaybackTarget | null) =>
  a?.mode === b?.mode && a?.deviceId === b?.deviceId && a?.web === b?.web;

const TAB_ID = crypto.randomUUID();
const CHANNEL = "listen-along-player";

export class PlaybackController {
  private target: PlaybackTarget | null = null;
  private np: NowPlaying | null = null;
  private engaged = false;
  private status: PlaybackStatus = { kind: "off" };

  /** What we last started, to avoid restarting the same play and to know what to pause. */
  private driving: { target: PlaybackTarget; playId: string; startedAt: number } | null = null;
  private startedLocalAt = 0;
  private lastCorrectionAt = 0;
  private measuredThisStart = false;
  private latency: Record<PlayerMode, number> = { browser: INITIAL_START_LATENCY_MS, connect: INITIAL_START_LATENCY_MS };

  private loop: ReturnType<typeof setInterval> | undefined;
  private ticking = false;
  /** Increments on every (re)start so stale async work can bail out. */
  private generation = 0;
  private channel: BroadcastChannel | null;

  constructor(
    private readonly clock: () => number,
    private readonly onStatus: (s: PlaybackStatus) => void,
  ) {
    this.channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
    this.channel?.addEventListener("message", (e: MessageEvent<{ type: string; tab: string }>) => {
      if (e.data?.type === "claim" && e.data.tab !== TAB_ID && this.engaged) {
        // Another tab took over this account's playback; let it, without touching the device.
        this.disengage({ kind: "other-tab" }, false);
      }
    });
  }

  /** Where to play. `engage` = start right away without a click (Connect device chosen). */
  setTarget(target: PlaybackTarget | null, engage: boolean): void {
    if (sameTarget(this.target, target)) return;
    void this.releaseDevice();
    this.target = target;
    this.engaged = !!target && engage;
    this.reconcile();
  }

  setNowPlaying(np: NowPlaying | null): void {
    this.np = np;
    this.reconcile();
  }

  /** User gesture: start (or resume) listening. Call synchronously from the click handler. */
  start(): void {
    if (!this.target) return;
    this.target.web?.activate();
    this.engaged = true;
    this.driving = null; // force a fresh start at the room position
    this.channel?.postMessage({ type: "claim", tab: TAB_ID });
    this.reconcile();
  }

  /** User gesture: stop playing here (stay in the room). */
  stop(): void {
    void this.releaseDevice();
    this.engaged = false;
    this.stopLoop();
    this.emit(this.target ? { kind: "needs-start" } : { kind: "off" });
  }

  dispose(): void {
    void this.releaseDevice();
    this.stopLoop();
    this.channel?.close();
    this.generation++;
  }

  // ---------- internals ----------

  private reconcile(): void {
    const t = this.target;
    if (!t) {
      this.stopLoop();
      return this.emit({ kind: "off" });
    }
    if (!this.engaged) {
      this.stopLoop();
      // Keep "paused outside"/"other tab" visible until the user acts.
      if (this.status.kind !== "paused-outside" && this.status.kind !== "other-tab") this.emit({ kind: "needs-start" });
      return;
    }
    const np = this.np;
    if (!np || np.pausedAt !== null) {
      this.stopLoop();
      void this.releaseDevice();
      return this.emit({ kind: "idle" });
    }
    const d = this.driving;
    if (d && sameTarget(d.target, t) && d.playId === np.playId && d.startedAt === np.startedAt) {
      this.ensureLoop();
      return;
    }
    void this.startPlayback(t, np);
  }

  private async startPlayback(t: PlaybackTarget, np: NowPlaying): Promise<void> {
    const gen = ++this.generation;
    this.stopLoop();
    // Nothing of ours is playing yet (first start, resume, tab takeover): make our device the active one first.
    const fresh = !this.driving;
    if (this.clock() - np.startedAt + this.latency[t.mode] >= np.track.durationMs - END_GUARD_MS) return this.emit({ kind: "idle" }); // about to advance
    this.emit({ kind: "starting" });
    try {
      await this.playOn(t, np, fresh);
    } catch (e) {
      console.warn("[listen-along] play failed", e instanceof SpotifyError ? { status: e.status, reason: e.reason, message: e.message } : e);
      if (gen !== this.generation) return;
      const message =
        t.web && e instanceof SpotifyError && e.status === 404
          ? "Spotify can't reach the player in this tab. Click Try again, or reload the page."
          : describePlaybackError(e);
      this.emit({ kind: "error", message });
      return;
    }
    if (gen !== this.generation) return;
    this.driving = { target: t, playId: np.playId, startedAt: np.startedAt };
    this.startedLocalAt = this.lastCorrectionAt = Date.now();
    this.measuredThisStart = false;
    this.ensureLoop();
  }

  /**
   * Plays the room's track on the target at the room's position (computed at send time).
   * Browser mode transfers playback to the SDK device first, as the Phase 0 spike did; a fresh SDK
   * device can also 404 for a moment before Spotify registers it, so 404s get one transfer + retry.
   */
  private async playOn(t: PlaybackTarget, np: NowPlaying, transferFirst: boolean): Promise<void> {
    const device = () => (t.web ? t.web.deviceId : t.deviceId);
    const position = () => this.clock() - np.startedAt + this.latency[t.mode];
    if (t.web && transferFirst) await transferPlayback(device());
    try {
      await playOnDevice(device(), np.track.uri, position());
    } catch (e) {
      if (!(e instanceof SpotifyError && e.status === 404)) throw e;
      await new Promise((r) => setTimeout(r, 1_000));
      if (t.web) await transferPlayback(device());
      await playOnDevice(device(), np.track.uri, position());
    }
  }

  private ensureLoop(): void {
    if (this.loop || !this.target) return;
    this.loop = setInterval(() => void this.tick(), CHECK_INTERVAL_MS[this.target.mode]);
  }

  private stopLoop(): void {
    clearInterval(this.loop);
    this.loop = undefined;
  }

  private async tick(): Promise<void> {
    const t = this.target;
    const np = this.np;
    const d = this.driving;
    if (this.ticking || !t || !np || !d || d.playId !== np.playId) return;
    this.ticking = true;
    const gen = this.generation;
    try {
      let observed: Observation | null;
      let rttMs = 0;
      if (t.web) {
        observed = await t.web.observe();
      } else {
        const r = await getPlaybackState();
        rttMs = r.rttMs;
        observed = observeConnect(r.state, t.deviceId, r.rttMs);
      }
      if (gen !== this.generation || this.np?.playId !== np.playId) return;

      const now = Date.now();
      const action = decideSync({
        mode: t.mode,
        wantUri: np.track.uri,
        durationMs: np.track.durationMs,
        expectedMs: this.clock() - np.startedAt,
        observed,
        msSinceStart: now - this.startedLocalAt,
        msSinceCorrection: now - this.lastCorrectionAt,
      });

      switch (action.kind) {
        case "settling":
          return;
        case "ok":
          this.learnLatency(t.mode, action.driftMs);
          return this.emit({ kind: "in-sync", driftMs: action.driftMs });
        case "seek": {
          this.learnLatency(t.mode, action.driftMs);
          this.lastCorrectionAt = now;
          this.emit({ kind: "correcting", driftMs: action.driftMs });
          if (t.web) await t.web.seek(action.targetMs);
          else await seekDevice(t.deviceId, action.targetMs + rttMs / 2);
          return;
        }
        case "external-pause":
          return this.disengage({ kind: "paused-outside", reason: "paused" }, false);
        case "external-track":
          return this.disengage({ kind: "paused-outside", reason: "track" }, false);
        case "elsewhere":
          return this.disengage({ kind: "paused-outside", reason: "elsewhere" }, false);
      }
    } catch (e) {
      // A failed measurement (rate limit, network blip) just skips this tick.
      if (e instanceof SpotifyError && e.status === 401) this.emit({ kind: "error", message: describePlaybackError(e) });
    } finally {
      this.ticking = false;
    }
  }

  /** Only the first measurement after a start says anything about start latency. */
  private learnLatency(mode: PlayerMode, driftMs: number): void {
    if (this.measuredThisStart) return;
    this.measuredThisStart = true;
    this.latency[mode] = updateStartLatency(this.latency[mode], driftMs);
  }

  private disengage(status: PlaybackStatus, pause: boolean): void {
    this.engaged = false;
    this.stopLoop();
    this.generation++;
    if (pause) void this.releaseDevice();
    else this.driving = null;
    this.emit(status);
  }

  /** Pause whatever we started (and only that). */
  private async releaseDevice(): Promise<void> {
    const d = this.driving;
    this.driving = null;
    if (!d) return;
    try {
      if (d.target.web) await d.target.web.pause();
      else await pauseDevice(d.target.deviceId);
    } catch {
      // already stopped / device gone
    }
  }

  private emit(s: PlaybackStatus): void {
    if (JSON.stringify(s) === JSON.stringify(this.status)) return;
    this.status = s;
    this.onStatus(s);
  }
}
