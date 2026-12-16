// Drives the listener's chosen Spotify Connect device to match the room's now-playing.
// Phase 2 adds the Web Playback SDK and drift correction; this is the Connect path.

import { useEffect, useRef, useState } from "react";
import type { NowPlaying } from "../../shared/types";
import { describePlaybackError, pauseDevice, playOnDevice } from "./spotify";

export function usePlayback(nowPlaying: NowPlaying | null, clock: () => number, deviceId: string | null, muted: boolean) {
  const [error, setError] = useState<string | null>(null);
  /** What we last told the device to do, so we only pause things we started. */
  const driving = useRef<{ deviceId: string; playId: string } | null>(null);

  const playId = nowPlaying?.playId ?? null;
  const startedAt = nowPlaying?.startedAt ?? null;
  const pausedAt = nowPlaying?.pausedAt ?? null;

  useEffect(() => {
    let cancelled = false;

    const stopIfDriving = async () => {
      const d = driving.current;
      driving.current = null;
      if (d) await pauseDevice(d.deviceId);
    };

    (async () => {
      try {
        // Switched devices: stop the old one first.
        if (driving.current && driving.current.deviceId !== deviceId) await stopIfDriving();

        if (!deviceId || muted || !nowPlaying || pausedAt !== null) {
          await stopIfDriving();
          return;
        }
        const position = clock() - nowPlaying.startedAt;
        if (position >= nowPlaying.track.durationMs) return; // the room is about to advance
        await playOnDevice(deviceId, nowPlaying.track.uri, position);
        if (!cancelled) {
          driving.current = { deviceId, playId: nowPlaying.playId };
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(describePlaybackError(e));
      }
    })();

    return () => {
      cancelled = true;
    };
    // Re-sync whenever the track, its clock, the device or mute changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playId, startedAt, pausedAt, deviceId, muted]);

  // Leaving the room stops what we started.
  useEffect(
    () => () => {
      const d = driving.current;
      if (d) void pauseDevice(d.deviceId).catch(() => {});
    },
    [],
  );

  return { error };
}
