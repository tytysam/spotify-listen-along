// The Spotify Web Playback SDK: this browser tab as a Spotify device.
// Desktop browsers only; mobile browsers report "unsupported" and the UI falls back to Connect.

import { getAccessToken } from "./spotify";
import { observeSdk, type Observation } from "./sync";

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
const READY_TIMEOUT_MS = 15_000;

export type WebPlayerStatus = "loading" | "ready" | "unsupported" | "error";

let sdkPromise: Promise<void> | null = null;

/** Loads the SDK script once per page. */
function loadSdk(): Promise<void> {
  if (window.Spotify) return Promise.resolve();
  sdkPromise ??= new Promise<void>((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const s = document.createElement("script");
    s.src = SDK_URL;
    s.async = true;
    s.onerror = () => {
      sdkPromise = null;
      reject(new Error("Couldn't load Spotify's web player (blocked by an extension or offline?)"));
    };
    document.head.appendChild(s);
  });
  return sdkPromise;
}

/** Protected-media support is a prerequisite; without it (e.g. some mobile browsers) the SDK can't play. */
const hasEme = () => typeof navigator !== "undefined" && "requestMediaKeySystemAccess" in navigator;
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

export interface WebPlayer {
  /** Current SDK device id (re-read each time: the SDK can re-register after a reconnect). */
  readonly deviceId: string;
  /** False between the SDK's "not_ready" and the next "ready". */
  readonly isReady: boolean;
  /** Unlocks audio; must be called synchronously from a click handler. */
  activate(): void;
  observe(): Promise<Observation | null>;
  seek(ms: number): Promise<void>;
  pause(): Promise<void>;
}

export type WebPlayerResult =
  | { status: "ready"; player: WebPlayer }
  | { status: "unsupported"; message: string }
  | { status: "error"; message: string };

const log = (...args: unknown[]) => console.info("[listen-along] web player:", ...args);

let shared: Promise<WebPlayerResult> | null = null;

/**
 * The page's one and only SDK player. The SDK isn't built for several players per page:
 * creating and disconnecting extras (React StrictMode, re-renders) can leave the surviving
 * device unregistered, so Spotify answers 404 to "play on this device". Created once, kept
 * for the life of the page; callers pause it rather than disconnect it.
 */
export function getWebPlayer(): Promise<WebPlayerResult> {
  shared ??= createWebPlayer("Listen Along").then((r) => {
    if (r.status === "error") shared = null; // allow a retry later
    return r;
  });
  return shared;
}

async function createWebPlayer(name: string): Promise<WebPlayerResult> {
  if (isMobile() || !hasEme()) {
    return { status: "unsupported", message: "This browser can't play Spotify directly. Pick a Spotify device instead." };
  }
  try {
    await loadSdk();
  } catch (e) {
    return { status: "error", message: e instanceof Error ? e.message : String(e) };
  }

  const player = new window.Spotify!.Player({
    name,
    volume: 0.8,
    getOAuthToken: (cb) => {
      getAccessToken().then(cb, () => {});
    },
  });
  const live = { deviceId: "", ready: false };

  const result = await new Promise<WebPlayerResult>((resolve) => {
    const timer = setTimeout(() => resolve({ status: "error", message: "Spotify's web player didn't start in time." }), READY_TIMEOUT_MS);
    const done = (r: WebPlayerResult) => {
      clearTimeout(timer);
      resolve(r);
    };
    player.addListener("ready", ({ device_id }) => {
      log("ready", device_id);
      live.deviceId = device_id;
      live.ready = true;
      done({ status: "ready", player: wrap(player, live) });
    });
    player.addListener("not_ready", ({ device_id }) => {
      log("not_ready", device_id);
      live.ready = false;
    });
    player.addListener("initialization_error", ({ message }) => {
      log("initialization_error", message);
      done({ status: "unsupported", message: `This browser can't play Spotify directly (${message}). Pick a Spotify device instead.` });
    });
    player.addListener("account_error", ({ message }) => {
      log("account_error", message);
      done({ status: "error", message: "Playing in the browser needs Spotify Premium." });
    });
    player.addListener("authentication_error", ({ message }) => {
      log("authentication_error", message);
      // Token probably expired between fetch and use: refresh; the SDK calls getOAuthToken again on reconnect.
      void getAccessToken(true);
      done({ status: "error", message: `Spotify rejected the login (${message}). Reload to try again.` });
    });
    player.addListener("playback_error", ({ message }) => log("playback_error", message));
    player.addListener("autoplay_failed", () => log("autoplay_failed (browser blocked audio until a click)"));
    void player.connect().then((ok) => {
      log("connect()", ok);
      if (!ok) done({ status: "error", message: "Spotify's web player couldn't connect." });
    });
  });

  if (result.status !== "ready") player.disconnect();
  return result;
}

function wrap(player: Spotify.Player, live: { deviceId: string; ready: boolean }): WebPlayer {
  return {
    get deviceId() {
      return live.deviceId;
    },
    get isReady() {
      return live.ready;
    },
    activate: () => {
      void player.activateElement().catch(() => {});
    },
    observe: async () => observeSdk(await player.getCurrentState(), Date.now()),
    seek: (ms) => player.seek(Math.max(0, Math.round(ms))),
    pause: () => player.pause().catch(() => {}),
  };
}
