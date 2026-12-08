import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { evaluatePictureEffect } from "@narriflow/composition-plan";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import { pictureEffectsStateAt } from "./picture-effects-preview";
import {
  compiledTilePreview,
  isAnimationEffect,
  TILE_CUT_SEC,
  TILE_HOLD_SEC,
  TILE_LEAD_SEC,
  TILE_WINDOW_SEC,
  tileFrameAt,
  tileShowsIncoming,
  tileTimeAt,
} from "./transition-tile-preview";
import { TILE_STILL_ASPECT, TILE_STILL_URLS, tileCoverStep, tileFrameSteps } from "./transition-tile-renderer";

/** A time 30% into the demo window, before the cut: every effect is visibly under way there. */
const MID_SEC = TILE_WINDOW_SEC * 0.3;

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
    expect(tileShowsIncoming(MID_SEC)).toBe(false);
    expect(tileShowsIncoming(TILE_CUT_SEC)).toBe(true);
    expect(tileShowsIncoming(TILE_WINDOW_SEC)).toBe(true);
  });

  test("before the cut a tile is mid-effect, and at the cut the slide sits on the mirrored tile", () => {
    const slide = compiledTilePreview("slide-left");
    expect(pictureEffectsStateAt(slide, MID_SEC).transitionSample?.offsetX).toBeLessThan(0);
    // At the cut the picture has travelled a full width: the incoming one starts on the mirrored tile, to the right.
    expect(pictureEffectsStateAt(slide, TILE_CUT_SEC, { playing: true }).transitionSample?.offsetX).toBeCloseTo(1, 9);
    const flash = pictureEffectsStateAt(compiledTilePreview("flash-black"), TILE_CUT_SEC);
    expect(flash.transitionSample?.covers[0]).toMatchObject({ color: "#000000", alpha: 1 });
    // The window's end is the picture at rest again.
    expect(pictureEffectsStateAt(slide, TILE_WINDOW_SEC).transitionSample).toBeNull();
  });

  test("the demo holds the still, plays, holds on the finished picture, and loops inside the window", () => {
    expect(tileTimeAt(0)).toBe(0);
    expect(tileTimeAt(TILE_LEAD_SEC / 2)).toBe(0);
    expect(tileTimeAt(TILE_LEAD_SEC + 0.5)).toBeCloseTo(0.5);
    expect(tileTimeAt(TILE_LEAD_SEC + TILE_WINDOW_SEC + TILE_HOLD_SEC / 2)).toBe(TILE_WINDOW_SEC);
    expect(tileTimeAt(TILE_LEAD_SEC + TILE_WINDOW_SEC + TILE_HOLD_SEC + TILE_LEAD_SEC + 0.25)).toBeCloseTo(0.25);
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
    const zoom = pictureEffectsStateAt(compiledTilePreview("zoom-in"), MID_SEC);
    expect(zoom.animationSample?.scaleX).toBeGreaterThan(1);
    expect(zoom.transitionSample).toBeNull();
    const fade = pictureEffectsStateAt(compiledTilePreview("fade-in"), MID_SEC);
    expect(fade.animationSample).toBeNull();
    expect(fade.topCovers[0]).toMatchObject({ layer: "frame-top" });
  });
});

describe("tile frames", () => {
  test("at rest every tile is still A as is (OpusClip)", () => {
    expect(tileFrameAt(null, 0)).toEqual({ still: "a", effects: null });
  });

  test("playing frames are every effect's own model, here at p = 0.30 on still A", () => {
    for (const type of [...TRANSITION_TYPES, ...ANIMATION_TYPES]) {
      const frame = tileFrameAt(type, MID_SEC, { playing: true });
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
    // Transitions switch to still B at the cut; Animations never do, and Slides stay on one still so they never snap.
    expect(tileFrameAt("push-in", 0.5, { playing: true }).still).toBe("b");
    expect(tileFrameAt("blur", 0.5, { playing: true }).still).toBe("b");
    for (const slide of ["slide-left", "slide-right", "slide-up", "slide-down"] as const) expect(tileFrameAt(slide, 0.5, { playing: true }).still).toBe("a");
    expect(tileFrameAt("zoom-in", 0.9, { playing: true }).still).toBe("a");
    expect(tileFrameAt(null, 0.4)).toEqual({ still: "a", effects: null });
  });

  test("reduced motion holds a tile's motion still and keeps its covers", () => {
    expect(tileFrameAt("slide-left", MID_SEC, { playing: true, reducedMotion: true }).effects).toBeNull();
    expect(tileFrameAt("fade-in", MID_SEC, { playing: true, reducedMotion: true }).effects?.covers).toHaveLength(1);
  });

  test("a tile cover-fits its 16:9 still, then runs the Studio's effect steps", () => {
    expect(TILE_STILL_ASPECT).toBe(16 / 9);
    // A 16:9 tile shows the still as is; a squarer tile zooms to crop its sides, a wider one to crop its top and bottom.
    expect(tileCoverStep(160, 90, 16 / 9).scale).toEqual([1, 1]);
    expect(tileCoverStep(100, 100, 16 / 9).scale[0]).toBeCloseTo(16 / 9, 9);
    expect(tileCoverStep(100, 100, 16 / 9).scale[1]).toBe(1);
    expect(tileCoverStep(320, 90, 16 / 9).scale[0]).toBe(1);
    expect(tileCoverStep(320, 90, 16 / 9).scale[1]).toBeCloseTo(2, 9);
    const rest = tileFrameSteps({ effects: null, width: 160, height: 90 });
    expect(rest.map((step) => step.kind)).toEqual(["geometry", "finish"]);
    const slide = tileFrameSteps({ ...tileFrameAt("slide-left", MID_SEC, { playing: true }), width: 160, height: 90 });
    expect(slide.map((step) => step.kind)).toEqual(["geometry", "geometry", "blur", "finish"]);
  });

  test("the two stills are real files the app serves", () => {
    for (const url of Object.values(TILE_STILL_URLS)) expect(existsSync(join(import.meta.dir, "../../../../../../../../public", url))).toBe(true);
    expect(TILE_STILL_URLS.a).not.toBe(TILE_STILL_URLS.b);
  });
});
