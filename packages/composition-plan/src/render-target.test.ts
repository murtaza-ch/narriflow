import { describe, expect, test } from "bun:test";
import { type CompositionTargetPlan, compositionOutputSize, planClipComposition } from "./clip-composition-plan";
import { compositionRenderPlan, compositionRenderTarget } from "./render-target";
import { everyLayerPlanInput, RENDER_TARGET_NUMBERS, targetNumbers } from "./render-target.fixtures";

function plan(resolution: "720p" | "1080p" | "4k", source: "video" | "audio" = "video") {
  const input = everyLayerPlanInput(resolution);
  const result = planClipComposition(
    source === "video"
      ? input
      : { ...input, source: { identity: "audio:key", kind: "audio", width: 0, height: 0 }, evidence: { layout: null }, assets: { ...input.assets, broll: undefined } },
  );
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

/** `value` with every zero made 4: a zero says nothing about doubling. */
function withoutZeros<T>(value: T): T {
  if (value === 0) return 4 as T;
  if (Array.isArray(value)) return value.map(withoutZeros) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, withoutZeros(field)])) as T;
}

const kinds = (target: CompositionTargetPlan) =>
  new Set([...target.scenes.flatMap((scene) => scene.layers), ...target.visualLayers].map((layer) => layer.kind));

describe("the 4K render target", () => {
  const targets = [plan("4k").targets[0]!, plan("4k", "audio").targets[0]!];

  test("the fixture draws every layer kind", () => {
    expect([...new Set(targets.flatMap((target) => [...kinds(target)]))].sort()).toEqual([
      "audiogram", "background", "broll-image", "caption", "inserted-scene", "logo", "media-overlay", "motion_graphic",
      "output-treatment", "picture_covers", "picture_effects", "source-video", "text",
    ]);
  });

  test("every canvas pixel is doubled and every other number is kept", () => {
    const rules: Readonly<Record<string, "double" | "keep">> = RENDER_TARGET_NUMBERS;
    const seen = new Set<string>();
    for (const target of targets.map(withoutZeros)) {
      const before = targetNumbers(target);
      const after = targetNumbers(compositionRenderTarget(target));
      expect(after.map(({ path }) => path)).toEqual(before.map(({ path }) => path));
      before.forEach(({ path, value }, index) => {
        const rule = rules[path];
        if (!rule) throw new Error(`${path} has no rule: list it in RENDER_TARGET_NUMBERS and scale it in render-target.ts if it is in canvas pixels`);
        expect([path, after[index]!.value]).toEqual([path, rule === "double" ? value * 2 : value]);
        seen.add(path);
      });
    }
    // A pixel field the fixture never draws would pass unchecked.
    expect(Object.keys(rules).filter((path) => rules[path] === "double" && !seen.has(path))).toEqual([]);
  });

  test("it remembers the planned canvas and doubles once", () => {
    const planned = plan("4k");
    const once = compositionRenderPlan(planned);
    expect(planned.targets[0]!.canvas).toMatchObject({ width: 1080, height: 1920 });
    expect(once.targets[0]).toMatchObject({ canvas: { width: 2160, height: 3840 }, planCanvas: { width: 1080, height: 1920 } });
    expect(compositionRenderPlan(once)).toEqual(once);
  });

  test("the planned 4K target is the 1080p one except for its output treatment", () => {
    const without = (target: CompositionTargetPlan) => ({ ...target, visualLayers: target.visualLayers.filter((layer) => layer.kind !== "output-treatment") });
    expect(without(plan("4k").targets[0]!)).toEqual(without(plan("1080p").targets[0]!));
  });

  test("720p and 1080p render the planned target itself", () => {
    for (const resolution of ["720p", "1080p"] as const) {
      const target = plan(resolution).targets[0]!;
      expect(compositionRenderTarget(target)).toBe(target);
    }
  });

  test("a 4K watermark is placed in the delivered frame", () => {
    const treatment = plan("4k").targets[0]!.visualLayers.find((layer) => layer.kind === "output-treatment")!;
    expect(treatment).toMatchObject({ resolution: "4k", scale: { numerator: 2, denominator: 1 }, watermark: { outputPx: { width: 2160, height: 3840 } } });
  });

  test("4K delivers twice the plan canvas on each side", () => {
    expect(compositionOutputSize({ width: 1920, height: 1080 }, "4k")).toEqual({ width: 3840, height: 2160 });
    expect(compositionOutputSize({ width: 1920, height: 1080 }, "720p")).toEqual({ width: 1280, height: 720 });
  });
});
