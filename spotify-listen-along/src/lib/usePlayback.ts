// React glue for PlaybackController: one controller per room visit, fed the room's nowPlaying and the chosen target.

import { useEffect, useRef, useState } from "react";
import type { NowPlaying } from "../../shared/types";
import { PlaybackController, type PlaybackStatus, type PlaybackTarget } from "./playback-controller";

export function usePlayback(nowPlaying: NowPlaying | null, clock: () => number, target: PlaybackTarget | null, autoEngage: boolean) {
  const [status, setStatus] = useState<PlaybackStatus>({ kind: "off" });
  const controllerRef = useRef<PlaybackController | null>(null);

  useEffect(() => {
    const c = new PlaybackController(clock, setStatus);
    controllerRef.current = c;
    return () => {
      c.dispose();
      controllerRef.current = null;
    };
  }, [clock]);

  useEffect(() => {
    controllerRef.current?.setTarget(target, autoEngage);
    // autoEngage only matters at the moment the target changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, clock]);

  useEffect(() => {
    controllerRef.current?.setNowPlaying(nowPlaying);
  }, [nowPlaying, clock]);

  return {
    status,
    /** Call directly from a click handler (browsers only unlock audio inside user gestures). */
    start: () => controllerRef.current?.start(),
    stop: () => controllerRef.current?.stop(),
  };
}
