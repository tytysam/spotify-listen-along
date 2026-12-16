import { describe, expect, it } from "vitest";
import {
  COOLDOWN_MS,
  decideSync,
  DRIFT_THRESHOLD_MS,
  ELSEWHERE_GRACE_MS,
  END_GUARD_MS,
  observeConnect,
  observeSdk,
  SETTLE_MS,
  updateStartLatency,
  type SyncInput,
} from "../src/lib/sync";

const URI = "spotify:track:0000000000000000000001";
const base = (over: Partial<SyncInput> = {}): SyncInput => ({
  mode: "browser",
  wantUri: URI,
  durationMs: 200_000,
  expectedMs: 60_000,
  observed: { uri: URI, positionMs: 60_000, paused: false },
  msSinceStart: 10_000,
  msSinceCorrection: 10_000,
  ...over,
});

describe("decideSync", () => {
  it("waits while the player settles after a start", () => {
    expect(decideSync(base({ msSinceStart: SETTLE_MS - 1, observed: null })).kind).toBe("settling");
  });

  it("is ok within the threshold and reports drift", () => {
    expect(decideSync(base({ observed: { uri: URI, positionMs: 60_400, paused: false } }))).toEqual({ kind: "ok", driftMs: 400 });
  });

  it("seeks to the room position beyond the threshold (browser 750ms, connect 2500ms)", () => {
    const ahead = { uri: URI, positionMs: 60_000 + DRIFT_THRESHOLD_MS.browser + 1, paused: false };
    expect(decideSync(base({ observed: ahead }))).toEqual({ kind: "seek", targetMs: 60_000, driftMs: 751 });
    // Same drift is fine for Connect, whose measurements are noisier.
    expect(decideSync(base({ mode: "connect", observed: ahead })).kind).toBe("ok");
    const behind = { uri: URI, positionMs: 60_000 - DRIFT_THRESHOLD_MS.connect - 1, paused: false };
    expect(decideSync(base({ mode: "connect", observed: behind })).kind).toBe("seek");
  });

  it("respects the cooldown between corrections", () => {
    const off = { uri: URI, positionMs: 65_000, paused: false };
    expect(decideSync(base({ observed: off, msSinceCorrection: COOLDOWN_MS - 1 })).kind).toBe("ok");
    expect(decideSync(base({ observed: off, msSinceCorrection: COOLDOWN_MS })).kind).toBe("seek");
  });

  it("treats a pause from outside as the user's choice", () => {
    expect(decideSync(base({ observed: { uri: URI, positionMs: 60_000, paused: true } })).kind).toBe("external-pause");
  });

  it("treats a different track as the user's choice, except right at the end of ours", () => {
    const other = { uri: "spotify:track:0000000000000000000009", positionMs: 3_000, paused: false };
    expect(decideSync(base({ observed: other }))).toEqual({ kind: "external-track", uri: other.uri });
    expect(decideSync(base({ observed: other, expectedMs: 200_000 - END_GUARD_MS + 1 })).kind).toBe("settling");
  });

  it("reports when our device isn't the one playing, after a grace period for new devices", () => {
    expect(decideSync(base({ observed: null, msSinceStart: ELSEWHERE_GRACE_MS - 1 })).kind).toBe("settling");
    expect(decideSync(base({ observed: null, msSinceStart: ELSEWHERE_GRACE_MS })).kind).toBe("elsewhere");
  });

  it("never corrects (or flags a pause) in the last stretch of the track", () => {
    const ended = { uri: URI, positionMs: 0, paused: true };
    expect(decideSync(base({ expectedMs: 199_000, observed: ended })).kind).toBe("ok");
  });

  it("never seeks to a negative position", () => {
    const a = decideSync(base({ expectedMs: -500, msSinceStart: 5_000, observed: { uri: URI, positionMs: 4_000, paused: false } }));
    expect(a).toMatchObject({ kind: "seek", targetMs: 0 });
  });
});

describe("updateStartLatency", () => {
  it("grows when we land behind and shrinks when we overshoot, within bounds", () => {
    expect(updateStartLatency(700, -500)).toBe(900);
    expect(updateStartLatency(700, 500)).toBe(500);
    expect(updateStartLatency(100, 5_000)).toBe(0);
    expect(updateStartLatency(2_400, -5_000)).toBe(2_500);
  });
});

describe("observations", () => {
  it("extrapolates SDK position from its sample time while playing, and undoes relinking", () => {
    const state = {
      paused: false,
      position: 10_000,
      timestamp: 1_000,
      track_window: { current_track: { uri: "spotify:track:relinked0000000000000", linked_from: { uri: URI } } },
    };
    expect(observeSdk(state, 1_250)).toEqual({ uri: URI, positionMs: 10_250, paused: false });
    expect(observeSdk({ ...state, paused: true }, 9_999)?.positionMs).toBe(10_000);
    expect(observeSdk(null, 0)).toBeNull();
    expect(observeSdk({ ...state, track_window: { current_track: null } }, 0)).toBeNull();
  });

  it("reads Connect state only for our device, compensating half the round trip", () => {
    const state = { device: { id: "dev1" }, is_playing: true, progress_ms: 30_000, item: { uri: URI } };
    expect(observeConnect(state, "dev1", 200)).toEqual({ uri: URI, positionMs: 30_100, paused: false });
    expect(observeConnect(state, "other", 200)).toBeNull();
    expect(observeConnect({ ...state, is_playing: false }, "dev1", 200)).toEqual({ uri: URI, positionMs: 30_000, paused: true });
    expect(observeConnect(null, "dev1", 0)).toBeNull();
  });
});
