import { type Ease, type Frames, kf, type ShapePiece, type Track } from "@narriflow/caption-scene";
import { transformPath, type Pt } from "./doodle-shape";
import { introAt, type Phases } from "./phases";

/**
 * Timing of one part of a doodle object (a die-cut sticker or a cozy icon) whose pieces share one track and one pivot. By
 * default a part arrives and leaves with the object. A part may instead snap on later in the intro (`appear`), snap off again
 * (`until`, a blink's frame), slide the last few units onto the object (`settle`) or pop about its own centre (`pop`). Every
 * change finishes by the intro's end, and at the intro's end every part not popping is back on the shared pivot, so a rock
 * (`withHoldMotion`) still turns the whole object as one. A popping part has its own pivot, so only an object that holds
 * still may use `pop`.
 */
export interface PartTiming {
  /** Intro fraction (0..1) at which the part snaps on. */
  readonly appear?: number;
  /** Intro fraction (0..1) at which it snaps off. */
  readonly until?: number;
  /** Units (x, y) it starts away from its place, settling onto it by the intro's end. */
  readonly settle?: Pt;
  /** Its own centre, units from the object's pivot: it grows from nothing about it, with one overshoot. */
  readonly pop?: Pt;
}

/** The latest a settle or a pop may finish, as an intro fraction. */
const SETTLED_BY = 0.96;

/** `piece` (on the object's shared `track`, path in px about the pivot) retimed by `timing`; `u` is one design unit, px. */
export function timePart<T extends ShapePiece>(piece: T, timing: PartTiming, ph: Phases, u: number): T {
  const track = piece.track;
  const fromMs = timing.appear !== undefined ? Math.max(piece.fromMs, introAt(ph, timing.appear)) : piece.fromMs;
  const toMs = timing.until !== undefined ? introAt(ph, timing.until) : piece.toMs;
  if (!(toMs > fromMs)) throw new Error(`${piece.id}: snaps off before it snaps on`);
  const start = timing.appear ?? 0;
  const doneMs = introAt(ph, Math.min(SETTLED_BY, start + 0.42));
  if (!(doneMs > fromMs)) throw new Error(`${piece.id}: appears too late to settle or pop`);
  const at = (frames: Frames | undefined, t: number, rest: number) => (frames ? kf(t, frames) : rest);
  if (timing.pop) {
    const [ox, oy] = [timing.pop[0] * u, timing.pop[1] * u];
    // Where the object puts the part's centre at `t`: its pivot plus the centre offset, scaled and turned with it.
    const centre = (t: number): [number, number] => {
      const s = at(track.sx, t, 1);
      const r = (at(track.rz, t, 0) * Math.PI) / 180;
      return [at(track.x, t, 0) + s * (ox * Math.cos(r) - oy * Math.sin(r)), at(track.y, t, 0) + s * (ox * Math.sin(r) + oy * Math.cos(r))];
    };
    const peakMs = fromMs + (doneMs - fromMs) * 0.6;
    const later = (frames: Frames | undefined) => (frames ?? []).filter((frame) => frame[0] > doneMs);
    const times = [fromMs, peakMs, doneMs, ...later(track.sx).map((frame) => frame[0])];
    const eases = new Map<number, Ease | undefined>(later(track.sx).map((frame) => [frame[0], frame[2]]));
    const keyed = (value: (t: number) => number, first?: Ease): Frames => times.map((t, index) => [t, value(t), index === 0 ? undefined : eases.get(t) ?? first] as const).map(([t, v, e]) => (e ? [t, v, e] : [t, v]));
    const s = (t: number) => at(track.sx, t, 1) * (t === fromMs ? 0 : t === peakMs ? 1.18 : 1);
    const own: Track = {
      x: keyed((t) => centre(t)[0], "out"),
      y: keyed((t) => centre(t)[1], "out"),
      sx: keyed(s, "out"),
      sy: keyed(s, "out"),
      ...(track.rz ? { rz: keyed((t) => at(track.rz, t, 0), "out") } : {}),
    };
    return { ...piece, fromMs, toMs, track: own, path: transformPath(piece.path, { dx: -ox, dy: -oy }) };
  }
  if (timing.settle) {
    const restMs = ph.introEnd;
    const glide = (frames: Frames | undefined, offset: number): Frames => {
      const rest = at(frames, restMs, 0);
      return [[fromMs, at(frames, fromMs, 0) + offset * u], [doneMs, rest, "out"]];
    };
    return { ...piece, fromMs, toMs, track: { ...track, x: glide(track.x, timing.settle[0]), y: glide(track.y, timing.settle[1]) } };
  }
  return { ...piece, fromMs, toMs };
}
