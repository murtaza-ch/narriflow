import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates, resolveMotionGraphic } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { COUNTDOWN_MAX_SECONDS, COUNTDOWN_MIN_BEAT_MS, COUNTDOWN_TIMING, COUNTDOWN_TRANSITION_MS, countdownPlan, tickDarkTimes } from "./countdown";

/**
 * countdown rules the conformance suite cannot state: the clamped sequence (whole, nonnegative, at
 * most 20 seconds together), real seconds when there is room and a sampled sequence when there is
 * not, a still end state from its arrival to the outro, one common size for every count state, both
 * phase labels always in the context line, and geometry that reads the printed value.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const templates = motionGraphicTemplates.filter((template) => template.family === "countdown");
const CANVAS = { width: 1080, height: 1920 };

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 6000): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

function plan(fields: Record<string, string>, toMs = 6000) {
  const resolved = resolveMotionGraphic({ templateId: "countdown-quiet-ring-timer", fields, images: {}, fonts: {}, colours: {} })!;
  return countdownPlan(resolved.fields, phases(0, toMs, COUNTDOWN_TIMING));
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);

describe("countdown programs", () => {
  test("seconds are whole and nonnegative, together at most 20; a blank phase counts nothing", () => {
    expect([plan({}).main, plan({}).rest]).toEqual([4, 1]);
    expect([plan({ seconds: "99", restSeconds: "99" }, 30000).main, plan({ seconds: "99", restSeconds: "99" }, 30000).rest]).toEqual([COUNTDOWN_MAX_SECONDS, 0]);
    expect([plan({ seconds: "15", restSeconds: "9" }, 30000).main, plan({ seconds: "15", restSeconds: "9" }, 30000).rest]).toEqual([15, 5]);
    expect([plan({ seconds: "-3", restSeconds: ".9" }).main, plan({ seconds: "-3", restSeconds: ".9" }).rest]).toEqual([0, 0]);
    expect(plan({ seconds: "", restSeconds: "" }).beats).toEqual([]);
  });

  test("real seconds when the graphic has room, the end state holding the rest; a short graphic samples", () => {
    const long = plan({ seconds: "4", restSeconds: "1" }, 30000);
    expect(long.beats.map((beat) => `${beat.phase}${beat.value}`)).toEqual(["main4", "main3", "main2", "main1", "rest1"]);
    for (const beat of long.beats) expect(Math.round(beat.endMs - beat.startMs)).toBe(1000);
    const short = plan({ seconds: "12", restSeconds: "8" }, 1000);
    expect(short.beats.length).toBeLessThan(20);
    expect(short.beats.length).toBeGreaterThan(0);
    expect(short.beats[0]!.value).toBe(12);
    for (const beat of short.beats) expect(beat.endMs - beat.startMs).toBeGreaterThanOrEqual(COUNTDOWN_MIN_BEAT_MS - 1e-6);
    for (const toMs of [1000, 6000, 30000]) {
      const ph = phases(0, toMs, COUNTDOWN_TIMING);
      const p = plan({ seconds: "20" }, toMs);
      expect(p.beats.length).toBeLessThanOrEqual(24);
      expect(p.endMs).toBeLessThan(ph.outroStart);
    }
  });

  test("from the end state's arrival to the outro every track, clip and window holds still, also sparse and short", () => {
    const sets: Record<string, string>[] = [
      {},
      { seconds: "", restSeconds: "", label: "", restLabel: "", completed: "" },
      { seconds: "0", restSeconds: "3" },
      { seconds: "3", restSeconds: "0", completed: "" },
      { seconds: "12", restSeconds: "8", label: "Extraordinary editing tips f", restLabel: "Breathe out slowly and relax", completed: "Extraordinary editin" },
      { label: "استعد", restLabel: "استراحة", completed: "انطلق!" },
    ];
    for (const toMs of [1000, 6000, 30000]) {
      const ph = phases(0, toMs, COUNTDOWN_TIMING);
      for (const fields of sets) {
        const settled = plan(fields, toMs).endMs + COUNTDOWN_TRANSITION_MS;
        const inHold = (t: number) => t > Math.max(settled, ph.introEnd) + 1e-6 && t < ph.outroStart - 1e-6;
        for (const template of templates) {
          for (const piece of pieces(template.id, fields, toMs)) {
            const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
            for (const [channel, frames] of channels) {
              expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
            }
            expect([template.id, toMs, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, toMs, piece.id, false]);
          }
        }
      }
    }
  });

  test("every count state of a graphic is set at one common size", () => {
    for (const template of templates) {
      for (const fields of [{}, { seconds: "12", restSeconds: "8" }, { seconds: "10", restSeconds: "1", completed: "" }]) {
        const sizes = new Set(pieces(template.id, fields).filter((piece) => /^(count|outline|solid):\d+$/u.test(local(piece)) && piece.kind === "text" && piece.text !== "Go!").map((piece) => (piece.kind === "text" ? piece.sizePx : 0)));
        expect([template.id, sizes.size]).toEqual([template.id, 1]);
      }
    }
  });

  test("both phase labels stay in the context line when either phase is zero", () => {
    for (const template of templates) {
      for (const fields of [{ seconds: "0" }, { restSeconds: "0" }, { seconds: "0", restSeconds: "0" }]) {
        const ids = pieces(template.id, fields).map(local);
        expect([template.id, fields, ids.some((id) => id.startsWith("ctx:label:")), ids.some((id) => id.startsWith("ctx:restLabel:"))]).toEqual([template.id, fields, true, true]);
      }
    }
  });

  test("the ring draws one arc per beat, the share of the phase its readout prints", () => {
    const fields = { seconds: "4", restSeconds: "2" };
    const arcs = pieces("countdown-quiet-ring-timer", fields, 30000).filter((piece) => local(piece).startsWith("arc:"));
    expect(arcs.length).toBe(plan(fields, 30000).beats.length);
  });

  test("the work underline reads each shown beat's value over its phase at the beat's start, sampled or not", () => {
    // The left and right ends of the full bar: the quiet track's path, where its track places it.
    const barEnds = (all: Piece[]): [number, number] => {
      const bar = all.find((piece) => local(piece) === "bar")!;
      const xs = (bar.kind === "shape" ? bar.path : []).flatMap((cmd) => (cmd[0] === "M" || cmd[0] === "L" ? [cmd[1]] : cmd[0] === "C" ? [cmd[1], cmd[3], cmd[5]] : []));
      const x = bar.track.x![0]![1];
      return [x + Math.min(...xs), x + Math.max(...xs)];
    };
    const at = (frames: readonly (readonly [number, number, unknown?])[], t: number): number => {
      let value = frames[0]![1];
      for (let k = 0; k < frames.length; k++) {
        const [time, v] = frames[k]!;
        if (time <= t) value = v;
        const next = frames[k + 1];
        if (time <= t && next && next[0] > t) return v + ((next[1] - v) * (t - time)) / (next[0] - time);
      }
      return value;
    };
    const cases: { fields: Record<string, string>; toMs: number; sampled: boolean }[] = [
      { fields: { seconds: "12", restSeconds: "8" }, toMs: 1700, sampled: true },
      { fields: { seconds: "12", restSeconds: "8" }, toMs: 3000, sampled: true },
      { fields: { seconds: "0", restSeconds: "15" }, toMs: 1500, sampled: true },
      { fields: { seconds: "4", restSeconds: "2" }, toMs: 30000, sampled: false },
    ];
    for (const { fields, toMs, sampled } of cases) {
      const p = plan(fields, toMs);
      expect([toMs, p.beats.length < p.main + p.rest]).toEqual([toMs, sampled]);
      const all = pieces("countdown-work-and-reset", fields, toMs);
      const [x1, x2] = barEnds(all);
      const fills = all.filter((piece) => /^fill:\d+$/u.test(local(piece)));
      expect(fills.length).toBe(p.beats.length);
      for (const beat of p.beats) {
        const visible = fills.filter((piece) => piece.fromMs <= beat.startMs && beat.startMs < piece.toMs);
        expect(visible.length).toBe(1);
        const share = (at(visible[0]!.clip!.x2 as readonly (readonly [number, number])[], beat.startMs) - x1) / (x2 - x1);
        expect([toMs, beat.phase, beat.value, share]).toEqual([toMs, beat.phase, beat.value, expect.closeTo(beat.value / beat.total, 6)]);
      }
    }
    // The reviewed case: 12 + 8 in 1.7 s keeps 12, then 2, then rest 1; at 700 ms the readout says 2 and the bar shows 2/12.
    const p = plan({ seconds: "12", restSeconds: "8" }, 1700);
    expect(p.beats.map((beat) => `${beat.phase}${beat.value}`)).toEqual(["main12", "main2", "rest1"]);
  });

  test("ticks go dark through each beat, the time left in the phase at every beat start", () => {
    const beats = plan({ seconds: "4", restSeconds: "0" }, 30000).beats;
    const dark = tickDarkTimes(beats, 24);
    for (const beat of beats) {
      // At a beat's start, the ticks still lit are value/total of the 24.
      const lit = dark.filter((t) => t > beat.startMs + 1e-6).length;
      expect(lit).toBe(Math.round((24 * beat.value) / beat.total));
    }
    expect(Math.max(...dark)).toBeCloseTo(beats[beats.length - 1]!.endMs, 6);
  });
});
