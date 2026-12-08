import { describe, expect, test } from "bun:test";
import { evaluatePictureEffect } from "@narriflow/composition-plan";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import { pictureEffectsStateAt } from "./picture-effects-preview";
import {
  compiledTilePreview,
  isAnimationEffect,
  TILE_CUT_SEC,
  TILE_HOLD_SEC,
  TILE_REST_PROGRESS,
  TILE_REST_SEC,
  TILE_WINDOW_SEC,
  tileFrameAt,
  tileShowsIncoming,
  tileTimeAt,
} from "./transition-tile-preview";
import { TILE_STILL_SIZE, tileCoverStep, tileFrameSteps, tileStillPixels } from "./transition-tile-renderer";

describe("a tile's demo window", () => {
  test("every shipped type compiles to one window the preview model paints", () => {
    for (const type of TRANSITION_TYPES) {
      const compiled = compiledTilePreview(type);
      expect(compiled.footage).toHaveLength(1);
      expect(compiledTilePreview(type)).toBe(compiled);
    }
  });

  test("the cut is the middle of the window: the incoming still shows from there", () => {
    expect(TILE_CUT_SEC).toBe(TILE_WINDOW_SEC / 2);
    expect(tileShowsIncoming(TILE_REST_SEC)).toBe(false);
    expect(tileShowsIncoming(TILE_CUT_SEC)).toBe(true);
    expect(tileShowsIncoming(TILE_WINDOW_SEC)).toBe(true);
  });

  test("at rest a tile is already mid-effect, and at the cut the slide sits on the mirrored tile", () => {
    const slide = compiledTilePreview("slide-left");
    expect(pictureEffectsStateAt(slide, TILE_REST_SEC).transitionSample?.offsetX).toBeLessThan(0);
    // At the cut the picture has travelled a full width: the incoming one starts on the mirrored tile, to the right.
    expect(pictureEffectsStateAt(slide, TILE_CUT_SEC, { playing: true }).transitionSample?.offsetX).toBeCloseTo(1, 9);
    const flash = pictureEffectsStateAt(compiledTilePreview("flash-black"), TILE_CUT_SEC);
    expect(flash.transitionSample?.covers[0]).toMatchObject({ color: "#000000", alpha: 1 });
    // The window's end is the picture at rest again.
    expect(pictureEffectsStateAt(slide, TILE_WINDOW_SEC).transitionSample).toBeNull();
  });

  test("the demo plays, holds on the finished picture, and loops inside the window", () => {
    expect(tileTimeAt(0)).toBe(0);
    expect(tileTimeAt(0.5)).toBeCloseTo(0.5);
    expect(tileTimeAt(TILE_WINDOW_SEC + TILE_HOLD_SEC / 2)).toBe(TILE_WINDOW_SEC);
    expect(tileTimeAt(TILE_WINDOW_SEC + TILE_HOLD_SEC + 0.25)).toBeCloseTo(0.25);
    for (let elapsed = 0; elapsed < 10; elapsed += 0.07) expect(tileTimeAt(elapsed)).toBeLessThanOrEqual(TILE_WINDOW_SEC);
  });
});

describe("an Animation tile's demo", () => {
  test("every animation compiles to one window, on the layer the plan puts it on", () => {
    for (const type of ANIMATION_TYPES) {
      const compiled = compiledTilePreview(type);
      expect(isAnimationEffect(type)).toBe(true);
      expect(compiled.footage.length + compiled.top.length).toBe(1);
      expect(compiled.footage.concat(compiled.top)[0]!.window.role).toBe("animation");
      expect(compiledTilePreview(type)).toBe(compiled);
    }
    expect(isAnimationEffect("blur" as never)).toBe(false);
  });

  test("pose animations scale the picture and cover animations dim it", () => {
    const zoom = pictureEffectsStateAt(compiledTilePreview("zoom-in"), TILE_REST_SEC);
    expect(zoom.animationSample?.scaleX).toBeGreaterThan(1);
    expect(zoom.transitionSample).toBeNull();
    const fade = pictureEffectsStateAt(compiledTilePreview("fade-in"), TILE_REST_SEC);
    expect(fade.animationSample).toBeNull();
    expect(fade.topCovers[0]).toMatchObject({ layer: "frame-top" });
  });
});

describe("tile frames", () => {
  test("the rest frame is every effect at p = 0.30, on still A", () => {
    expect(TILE_REST_PROGRESS).toBe(0.3);
    for (const type of [...TRANSITION_TYPES, ...ANIMATION_TYPES]) {
      const frame = tileFrameAt(type, TILE_REST_SEC, { playing: true });
      const expected = evaluatePictureEffect(type, 0.3, TILE_WINDOW_SEC);
      expect(frame.still).toBe("a");
      const sample = isAnimationEffect(type) ? frame.effects?.animation : frame.effects?.transition;
      if (expected.covers.some((cover) => cover.layer === "frame-top")) {
        // Cover Animations: the tile lays the frame-top cover on its picture.
        expect(frame.effects?.covers?.[0]?.alpha).toBeCloseTo(expected.covers[0]!.alpha, 9);
        continue;
      }
      expect(sample?.scaleX ?? 1).toBeCloseTo(expected.scaleX, 9);
      expect(sample?.offsetX ?? 0).toBeCloseTo(expected.offsetX, 9);
      expect(sample?.offsetY ?? 0).toBeCloseTo(expected.offsetY, 9);
      expect(sample?.radial ?? 0).toBeCloseTo(expected.radial, 9);
    }
  });

  test("hovering plays at display cadence: two display ticks inside one 30 fps frame differ", () => {
    // 0.401 s and 0.409 s share output frame 12 of 30 fps; playing reads each tick's own progress.
    const early = tileFrameAt("slide-left", 0.401, { playing: true }).effects!.transition!.offsetX;
    const late = tileFrameAt("slide-left", 0.409, { playing: true }).effects!.transition!.offsetX;
    expect(late).not.toBe(early);
    expect(late).toBeCloseTo(evaluatePictureEffect("slide-left", 0.409).offsetX, 9);
    // Transitions switch to still B at the cut; Animations never do.
    expect(tileFrameAt("slide-left", 0.5, { playing: true }).still).toBe("b");
    expect(tileFrameAt("zoom-in", 0.9, { playing: true }).still).toBe("a");
    expect(tileFrameAt(null, 0.4)).toEqual({ still: "a", effects: null });
  });

  test("reduced motion holds a tile's motion still and keeps its covers", () => {
    expect(tileFrameAt("slide-left", TILE_REST_SEC, { playing: true, reducedMotion: true }).effects).toBeNull();
    expect(tileFrameAt("fade-in", TILE_REST_SEC, { playing: true, reducedMotion: true }).effects?.covers).toHaveLength(1);
  });

  test("a tile cover-fits its square still, then runs the Studio's effect steps", () => {
    expect(tileCoverStep(100, 100).scale).toEqual([1, 1]);
    expect(tileCoverStep(400, 300).scale).toEqual([1, 4 / 3]);
    expect(tileCoverStep(300, 400).scale).toEqual([4 / 3, 1]);
    const rest = tileFrameSteps({ effects: null, width: 100, height: 100 });
    expect(rest.map((step) => step.kind)).toEqual(["geometry", "finish"]);
    const slide = tileFrameSteps({ ...tileFrameAt("slide-left", TILE_REST_SEC, { playing: true }), width: 100, height: 100 });
    expect(slide.map((step) => step.kind)).toEqual(["geometry", "geometry", "blur", "finish"]);
  });

  test("the stills are fixed, opaque pixels, rows bottom-up", () => {
    const a = tileStillPixels("a");
    expect(a).toHaveLength(TILE_STILL_SIZE * TILE_STILL_SIZE * 4);
    expect(tileStillPixels("a")).toEqual(a);
    expect(tileStillPixels("b")).not.toEqual(a);
    for (let index = 3; index < a.length; index += 4 * 97) expect(a[index]).toBe(255);
    // Still A's glow is at 38% from the top: row (1 - 0.38) of the bottom-up rows, at the centre column.
    const at = (row: number, column: number) => a[(row * TILE_STILL_SIZE + column) * 4]!;
    const centre = TILE_STILL_SIZE / 2;
    expect(at(Math.round(TILE_STILL_SIZE * 0.62), centre)).toBeGreaterThan(at(Math.round(TILE_STILL_SIZE * 0.1), centre));
  });
});
