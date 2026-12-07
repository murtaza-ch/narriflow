import { describe, expect, test } from "bun:test";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import { pictureEffectsStateAt } from "./picture-effects-preview";
import { compiledTilePreview, isAnimationEffect, TILE_CUT_SEC, TILE_HOLD_SEC, TILE_REST_SEC, TILE_WINDOW_SEC, tileShowsIncoming, tileTimeAt } from "./transition-tile-preview";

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

  test("at rest a tile is already mid-effect, and at the cut it is at the effect's peak", () => {
    const slide = compiledTilePreview("slide-left");
    expect(pictureEffectsStateAt(slide, TILE_REST_SEC).transitionPose?.tx).toBeLessThan(0);
    // At the cut the outgoing picture is 92% off and the incoming one starts from the other side.
    expect(Math.abs(pictureEffectsStateAt(slide, TILE_CUT_SEC).transitionPose?.tx ?? 0)).toBeCloseTo(0.92, 1);
    const flash = pictureEffectsStateAt(compiledTilePreview("flash-black"), TILE_CUT_SEC);
    expect(flash.footageCovers[0]).toMatchObject({ kind: "color", color: "#000000" });
    // The window's end is the picture at rest again.
    expect(pictureEffectsStateAt(slide, TILE_WINDOW_SEC).transitionPose).toBeNull();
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

  test("pose animations move the picture and cover animations dim the whole frame", () => {
    const zoom = pictureEffectsStateAt(compiledTilePreview("zoom-in"), TILE_REST_SEC);
    expect(zoom.animationPose?.sx).toBeGreaterThan(1);
    expect(zoom.transitionPose).toBeNull();
    const fade = pictureEffectsStateAt(compiledTilePreview("fade-in"), TILE_REST_SEC);
    expect(fade.animationPose).toBeNull();
    expect(fade.topCovers[0]).toMatchObject({ kind: "color" });
    // The last frame of the demo window is nearly the full zoom.
    expect(pictureEffectsStateAt(compiledTilePreview("zoom-in"), TILE_WINDOW_SEC - 1 / 30).animationPose?.sx).toBeGreaterThan(1.4);
  });
});
