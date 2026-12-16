// Minimal typings for the Spotify Web Playback SDK (https://sdk.scdn.co/spotify-player.js), only what we use.

declare namespace Spotify {
  interface WebPlaybackTrack {
    uri: string;
    id: string | null;
    name: string;
    linked_from?: { uri: string | null; id: string | null } | null;
  }

  interface WebPlaybackState {
    paused: boolean;
    position: number;
    duration: number;
    timestamp?: number;
    track_window: { current_track: WebPlaybackTrack | null };
  }

  interface WebPlaybackError {
    message: string;
  }

  interface PlayerInit {
    name: string;
    getOAuthToken: (cb: (token: string) => void) => void;
    volume?: number;
  }

  class Player {
    constructor(init: PlayerInit);
    connect(): Promise<boolean>;
    disconnect(): void;
    activateElement(): Promise<void>;
    getCurrentState(): Promise<WebPlaybackState | null>;
    seek(positionMs: number): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    addListener(event: "ready" | "not_ready", cb: (e: { device_id: string }) => void): boolean;
    addListener(event: "player_state_changed", cb: (state: WebPlaybackState | null) => void): boolean;
    addListener(
      event: "initialization_error" | "authentication_error" | "account_error" | "playback_error" | "autoplay_failed",
      cb: (e: WebPlaybackError) => void,
    ): boolean;
    removeListener(event: string): boolean;
  }
}

interface Window {
  Spotify?: typeof Spotify;
  onSpotifyWebPlaybackSDKReady?: () => void;
}
