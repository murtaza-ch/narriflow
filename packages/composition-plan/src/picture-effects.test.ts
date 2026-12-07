import { describe, expect, test } from "bun:test";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import {
  PICTURE_EFFECT_ANCHOR,
  PICTURE_EFFECT_CONSTANTS,
  evaluatePictureEffect,
  evaluatePictureEffectExpr,
  pictureEffectDefinition,
  printFfmpegExpression,
  type PictureEffectExpr,
  type PictureEffectTrees,
  type PictureEffectType,
} from "./picture-effects";

const ALL_TYPES: readonly PictureEffectType[] = [...TRANSITION_TYPES, ...ANIMATION_TYPES];
const DURATIONS = [0.2, 1, 5];
const samples = Array.from({ length: 101 }, (_, index) => index / 100);

/** A tiny interpreter for the FFmpeg expression subset the printer emits. */
function evaluateFfmpegExpression(text: string, variables: Record<string, number>): number {
  const tokens = text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+\.?\d*(?:[eE][-+]?\d+)?|[-+*/(),]/g) ?? [];
  let position = 0;
  const peek = () => tokens[position];
  const take = () => tokens[position++];
  const expect_ = (token: string) => {
    if (take() !== token) throw new Error(`expected ${token} in ${text}`);
  };
  const functions: Record<string, (...args: number[]) => number> = {
    if: (condition, then, otherwise) => (condition !== 0 ? then : otherwise),
    lt: (a, b) => (a < b ? 1 : 0),
    min: Math.min,
    max: Math.max,
    abs: Math.abs,
    pow: Math.pow,
    cos: Math.cos,
  };
  function parseExpression(): number {
    let value = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const operator = take();
      const right = parseTerm();
      value = operator === "+" ? value + right : value - right;
    }
    return value;
  }
  function parseTerm(): number {
    let value = parseUnary();
    while (peek() === "*" || peek() === "/") {
      const operator = take();
      const right = parseUnary();
      value = operator === "*" ? value * right : value / right;
    }
    return value;
  }
  function parseUnary(): number {
    if (peek() === "-") {
      take();
      return -parseUnary();
    }
    return parsePrimary();
  }
  function parsePrimary(): number {
    const token = take();
    if (token === undefined) throw new Error(`unexpected end of ${text}`);
    if (token === "(") {
      const value = parseExpression();
      expect_(")");
      return value;
    }
    if (/^\d/.test(token)) return Number(token);
    if (peek() === "(") {
      take();
      const args: number[] = [];
      if (peek() !== ")") {
        args.push(parseExpression());
        while (peek() === ",") {
          take();
          args.push(parseExpression());
        }
      }
      expect_(")");
      const fn = functions[token];
      if (!fn) throw new Error(`unsupported function ${token}`);
      return fn(...args);
    }
    if (token === "PI") return Math.PI;
    const variable = variables[token];
    if (variable === undefined) throw new Error(`unknown identifier ${token}`);
    return variable;
  }
  const value = parseExpression();
  if (position !== tokens.length) throw new Error(`trailing tokens in ${text}`);
  return value;
}

describe("evaluatePictureEffect", () => {
  test("every transition is at rest at both ends of its window", () => {
    for (const type of TRANSITION_TYPES) {
      for (const p of [0, 1]) {
        const frame = evaluatePictureEffect(type, p);
        expect(frame.scaleX).toBe(1);
        expect(frame.scaleY).toBe(1);
        expect(Math.abs(frame.translateX)).toBe(0);
        expect(Math.abs(frame.translateY)).toBe(0);
        expect(frame.blurFraction).toBe(0);
        for (const cover of frame.covers) {
          expect(cover.kind === "color" ? cover.alpha : cover.closeFraction).toBe(0);
        }
      }
    }
  });

  test("animations start and end per their semantics", () => {
    const at = (type: (typeof ANIMATION_TYPES)[number], p: number) => evaluatePictureEffect(type, p);
    const alpha = (type: (typeof ANIMATION_TYPES)[number], p: number) => {
      const cover = at(type, p).covers[0];
      if (cover?.kind !== "color") throw new Error("expected a colour cover");
      return cover.alpha;
    };
    expect(alpha("fade-in", 0)).toBe(1);
    expect(alpha("fade-in", 1)).toBe(0);
    expect(alpha("fade-out", 0)).toBe(0);
    expect(alpha("fade-out", 1)).toBe(1);
    expect(alpha("cross-fade", 0)).toBeCloseTo(0, 12);
    expect(alpha("cross-fade", 1)).toBeCloseTo(0, 12);
    expect(alpha("cross-fade", 0.5)).toBeCloseTo(PICTURE_EFFECT_CONSTANTS.crossFade.peakAlpha, 12);
    expect(at("zoom-in", 0).scaleX).toBe(1);
    expect(at("zoom-in", 1).scaleX).toBeCloseTo(1.5, 12);
    expect(at("zoom-out", 0).scaleX).toBeCloseTo(1.5, 12);
    expect(at("zoom-out", 1).scaleX).toBeCloseTo(1, 12);
    for (const type of ["cross-zoom", "punch-in", "slow-push"] as const) {
      expect(at(type, 0).scaleX).toBeCloseTo(1, 12);
      expect(at(type, 1).scaleX).toBeCloseTo(1, 12);
    }
    expect(at("cross-zoom", 0.5).scaleX).toBeCloseTo(1.43, 12);
    expect(at("cross-zoom", 0.5).blurFraction).toBeGreaterThan(0);
  });

  test("fade out reaches black and fade in starts black on the frame-top layer", () => {
    for (const type of ["fade-in", "fade-out", "cross-fade"] as const) {
      expect(evaluatePictureEffect(type, 0.5).covers[0]).toMatchObject({ kind: "color", color: "#000000", layer: "frame-top" });
    }
  });

  test("transition covers sit above the footage", () => {
    for (const type of ["flash-black", "flash-white", "wink", "light"] as const) {
      expect(evaluatePictureEffect(type, 0.5).covers[0]?.layer).toBe("above-footage");
    }
  });

  test("scale never drops below 1 for any effect", () => {
    for (const type of ALL_TYPES) {
      for (const durationSec of DURATIONS) {
        for (const p of samples) {
          const frame = evaluatePictureEffect(type, p, durationSec);
          expect(frame.scaleX).toBeGreaterThanOrEqual(1 - 1e-12);
          expect(frame.scaleY).toBeGreaterThanOrEqual(1 - 1e-12);
        }
      }
    }
  });

  test("the cut peaks match the constants table", () => {
    const peak = (type: PictureEffectType) => evaluatePictureEffect(type, 0.5);
    expect(peak("flash-black").covers[0]).toMatchObject({ alpha: 1 });
    expect(peak("light").covers[0]).toMatchObject({ alpha: 0.85, color: "#FFE6BF" });
    expect(peak("push-in").scaleX).toBeCloseTo(1.65, 12);
    expect(peak("push-in").scaleY).toBeCloseTo(1.65, 12);
    expect(peak("stretch").scaleX).toBeCloseTo(2.1, 12);
    expect(peak("stretch").scaleY).toBe(1);
    expect(peak("blur").blurFraction).toBeCloseTo(0.031, 12);
    expect(peak("wink").covers[0]).toMatchObject({ kind: "bars", closeFraction: 1 });
  });

  test("zoom anchors at (0.5, 0.4)", () => {
    expect(PICTURE_EFFECT_ANCHOR).toEqual({ x: 0.5, y: 0.4 });
    for (const type of ALL_TYPES) expect(pictureEffectDefinition(type).anchor).toBe(PICTURE_EFFECT_ANCHOR);
  });

  test("transitions cut at the window centre, animations have no cut", () => {
    for (const type of TRANSITION_TYPES) expect(pictureEffectDefinition(type).cutAt).toBe(0.5);
    for (const type of ANIMATION_TYPES) expect(pictureEffectDefinition(type).cutAt).toBeUndefined();
  });

  test("slides move the outgoing picture 92% off, then bring the incoming one in from the other side", () => {
    const justBefore = 0.5 - 1e-9;
    const cases = [
      ["slide-left", "translateX", -1],
      ["slide-right", "translateX", 1],
      ["slide-up", "translateY", -1],
      ["slide-down", "translateY", 1],
    ] as const;
    for (const [type, axis, sign] of cases) {
      const outgoing = evaluatePictureEffect(type, justBefore);
      const incoming = evaluatePictureEffect(type, 0.5);
      expect(outgoing[axis]).toBeCloseTo(sign * 0.92, 6);
      expect(incoming[axis]).toBeCloseTo(-sign * 0.92, 12);
      const other = axis === "translateX" ? "translateY" : "translateX";
      expect(outgoing[other]).toBe(0);
      expect(evaluatePictureEffect(type, 0.5).edgeFill).toEqual({
        mode: "mirror",
        axis: axis === "translateX" ? "x" : "y",
      });
    }
  });

  test("slides keep moving toward the cut and settle after it", () => {
    const x = (p: number) => Math.abs(evaluatePictureEffect("slide-left", p).translateX);
    for (let index = 1; index < 50; index += 1) expect(x(index / 100)).toBeGreaterThan(x((index - 1) / 100));
    for (let index = 51; index <= 100; index += 1) expect(x(index / 100)).toBeLessThan(x((index - 1) / 100));
  });

  test("punch in ramps last 0.1 s each, whatever the block length", () => {
    const scale = (p: number, durationSec: number) => evaluatePictureEffect("punch-in", p, durationSec).scaleX;
    expect(scale(0.1 / 2, 2)).toBeCloseTo(1.13, 12);
    expect(scale(1 - 0.1 / 2, 2)).toBeCloseTo(1.13, 12);
    expect(scale(0.5, 2)).toBeCloseTo(1.13, 12);
    expect(scale(0.025, 2)).toBeGreaterThan(1);
    expect(scale(0.025, 2)).toBeLessThan(1.13);
    // A 0.2 s block is all ramps.
    expect(scale(0.5, 0.2)).toBeCloseTo(1.13, 12);
    expect(scale(0.25, 0.2)).toBeLessThan(1.13);
  });

  test("slow push peaks at 1.12 and eases back by the end", () => {
    const scale = (p: number) => evaluatePictureEffect("slow-push", p).scaleX;
    expect(scale(0.85)).toBeCloseTo(1.12, 12);
    expect(scale(0.42)).toBeLessThan(scale(0.85));
    expect(scale(0.95)).toBeLessThan(scale(0.85));
    expect(scale(1)).toBeCloseTo(1, 12);
  });

  test("clamps p outside 0..1", () => {
    expect(evaluatePictureEffect("zoom-in", 2)).toEqual(evaluatePictureEffect("zoom-in", 1));
    expect(evaluatePictureEffect("zoom-in", -1)).toEqual(evaluatePictureEffect("zoom-in", 0));
  });

  test("rejects a type outside the catalog", () => {
    expect(() => pictureEffectDefinition("glitch" as PictureEffectType)).toThrow("Unknown picture effect");
  });
});

describe("printFfmpegExpression", () => {
  const collect = (trees: PictureEffectTrees): PictureEffectExpr[] => [
    trees.pose.scaleX,
    trees.pose.scaleY,
    trees.pose.translateX,
    trees.pose.translateY,
    trees.pose.blurFraction,
    ...trees.covers.map((cover) => (cover.kind === "color" ? cover.alpha : cover.closeFraction)),
  ];

  test("agrees with the evaluator for every effect, duration and sampled p", () => {
    let checked = 0;
    for (const type of ALL_TYPES) {
      for (const durationSec of DURATIONS) {
        const trees = pictureEffectDefinition(type).trees(durationSec);
        for (const tree of collect(trees)) {
          const printed = printFfmpegExpression(tree, "pp");
          for (const p of samples) {
            const expected = evaluatePictureEffectExpr(tree, p);
            expect(Math.abs(evaluateFfmpegExpression(printed, { pp: p }) - expected)).toBeLessThan(1e-9);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(10_000);
  });

  test("embeds the progress expression, parenthesised, and reads it from the clock", () => {
    const tree = pictureEffectDefinition("flash-black").trees(1).covers[0];
    if (tree?.kind !== "color") throw new Error("expected a colour cover");
    const printed = printFfmpegExpression(tree.alpha, "(t-12.25)/0.5");
    expect(printed).toContain("((t-12.25)/0.5)");
    for (const p of samples) {
      const time = 12.25 + 0.5 * p;
      expect(evaluateFfmpegExpression(printed, { t: time })).toBeCloseTo(evaluatePictureEffectExpr(tree.alpha, p), 9);
    }
  });

  test("operators the catalog does not use still round-trip", () => {
    const c = (value: number): PictureEffectExpr => ({ op: "const", value });
    const pNode: PictureEffectExpr = { op: "p" };
    const tree: PictureEffectExpr = {
      op: "add",
      a: { op: "max", a: pNode, b: c(-0.25) },
      b: { op: "pow", a: { op: "add", a: pNode, b: c(1) }, b: c(2) },
    };
    const printed = printFfmpegExpression(tree, "pp");
    for (const p of samples) {
      expect(evaluateFfmpegExpression(printed, { pp: p })).toBeCloseTo(evaluatePictureEffectExpr(tree, p), 12);
    }
  });

  test("prints only the FFmpeg subset", () => {
    for (const type of ALL_TYPES) {
      for (const tree of collect(pictureEffectDefinition(type).trees(1))) {
        const printed = printFfmpegExpression(tree, "pp");
        expect(printed).not.toMatch(/ifLess|clamp|Math|undefined|NaN|e[-+]\d/);
      }
    }
    const slide = pictureEffectDefinition("slide-left").trees(1).pose.translateX;
    expect(printFfmpegExpression(slide, "pp")).toMatch(/^if\(lt\(\(pp\),0\.5\),/);
  });
});
