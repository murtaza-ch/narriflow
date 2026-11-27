import { describe, expect, test } from "bun:test";
import {
  collisionMessage,
  findPreviewCollisions,
  frameBox,
  freeLogoCell,
  logoRect,
  nearestClearAnchorY,
  rectsCollide,
} from "./brand-preview-collisions";
import { PLATFORM_SAFE_ZONES, platformSafeZones } from "./platform-safe-zones";

const tiktok = platformSafeZones("tiktok");
const margin = { x: 24 / 1080, y: 24 / 1920 };

describe("platform safe zones", () => {
  test("every platform draws a top bar, a button rail and a caption block inside the frame", () => {
    expect(PLATFORM_SAFE_ZONES.map((platform) => platform.id)).toEqual(["tiktok", "reels", "shorts"]);
    for (const platform of PLATFORM_SAFE_ZONES) {
      expect(platform.zones.map((zone) => zone.kind).sort()).toEqual(["caption", "rail", "top"]);
      for (const { rect } of platform.zones) {
        expect(rect.w).toBeGreaterThan(0);
        expect(rect.h).toBeGreaterThan(0);
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.w).toBeLessThanOrEqual(1);
        expect(rect.y + rect.h).toBeLessThanOrEqual(1);
      }
    }
  });

  test("the middle of the frame is clear on every platform", () => {
    const middle = { x: 0.1, y: 0.4, w: 0.7, h: 0.1 };
    for (const platform of PLATFORM_SAFE_ZONES) expect(findPreviewCollisions({ captions: middle }, platform)).toEqual([]);
  });
});

describe("collisions", () => {
  test("an edge touch is not a collision", () => {
    expect(rectsCollide({ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0, w: 0.5, h: 0.5 })).toBe(false);
    expect(rectsCollide({ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.4, y: 0.4, w: 0.5, h: 0.5 })).toBe(true);
  });

  test("captions low in the frame sit under TikTok's caption", () => {
    const collisions = findPreviewCollisions({ captions: { x: 0.15, y: 0.8, w: 0.6, h: 0.08 } }, tiktok);
    expect(collisions.map((collision) => collision.element)).toEqual(["captions"]);
    expect(collisionMessage(collisions[0]!, tiktok)).toBe("Captions sit under TikTok's caption");
  });

  test("each element reports the zone it overlaps most, in captions, title, logo order", () => {
    const logo = logoRect("bot-right", { w: 0.15, h: 0.06 }, margin);
    const collisions = findPreviewCollisions({ logo, title: { x: 0.07, y: 0.02, w: 0.86, h: 0.1 }, captions: null }, tiktok);
    expect(collisions.map((collision) => [collision.element, collision.zone.kind])).toEqual([["title", "top"], ["logo", "caption"]]);
    expect(collisionMessage(collisions[1]!, platformSafeZones("reels"))).toBe("The logo sits under Reels' caption");
  });
});

describe("Fix positions", () => {
  test("captions move to the nearest whole percent that measures clear", () => {
    // Anchored at 84 %, the box spans 80–88 %; TikTok's caption block starts at 76 %.
    const box = { x: 0.15, y: 0.8, w: 0.6, h: 0.08 };
    const anchor = nearestClearAnchorY({ box, anchorPct: 84, range: [0, 100], obstacles: tiktok.zones.map((zone) => zone.rect) });
    expect(anchor).toBe(71);
    const moved = { ...box, y: box.y + (anchor! - 84) / 100 };
    expect(findPreviewCollisions({ captions: moved }, tiktok)).toEqual([]);
  });

  test("no clear position leaves the warning without a Fix", () => {
    const tall = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    expect(nearestClearAnchorY({ box: tall, anchorPct: 50, range: [0, 100], obstacles: tiktok.zones.map((zone) => zone.rect) })).toBeNull();
  });

  test("an anchor outside the allowed range is never offered", () => {
    const box = { x: 0.15, y: 0.8, w: 0.6, h: 0.08 };
    expect(nearestClearAnchorY({ box, anchorPct: 84, range: [80, 100], obstacles: tiktok.zones.map((zone) => zone.rect) })).toBeNull();
  });

  test("the logo moves to the nearest free edge cell, avoiding the captions too", () => {
    const size = { w: 0.15, h: 0.06 };
    // TikTok's top bar spans the width and its rail the right edge: only the left middle is free.
    const captions = { x: 0.1, y: 0.6, w: 0.8, h: 0.1 };
    const obstacles = [...tiktok.zones.map((zone) => zone.rect), captions];
    const cell = freeLogoCell({ size, margin, current: "bot-right", obstacles });
    expect(cell).toBe("mid-left");
    // Captions across the middle take that cell too.
    expect(freeLogoCell({ size, margin, current: "bot-right", obstacles: [...obstacles, { x: 0, y: 0.45, w: 1, h: 0.1 }] })).toBeNull();
    expect(findPreviewCollisions({ logo: logoRect(cell!, size, margin) }, tiktok)).toEqual([]);
  });

  test("a logo too large for any free cell gets no Fix", () => {
    expect(freeLogoCell({ size: { w: 0.9, h: 0.5 }, margin, current: "center", obstacles: tiktok.zones.map((zone) => zone.rect) })).toBeNull();
  });

  test("logo placement mirrors the composition plan's grid", () => {
    expect(logoRect("top-left", { w: 0.2, h: 0.1 }, margin)).toEqual({ x: margin.x, y: margin.y, w: 0.2, h: 0.1 });
    const centre = logoRect("center", { w: 0.2, h: 0.1 }, margin);
    expect(centre.x).toBeCloseTo(0.4);
    expect(centre.y).toBeCloseTo(0.45);
  });
});

describe("measured boxes", () => {
  const frame = { left: 0, top: 0, width: 300, height: 533 };
  const px = (x: number, y: number, w: number, h: number) => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h });

  test("a box drawn past the frame's edge keeps its whole size", () => {
    // A title centred on 100 % whose box spans 84–116 % of the height.
    const box = frameBox([px(30, 0.84 * 533, 240, 0.32 * 533)], frame)!;
    expect(box.y).toBeCloseTo(0.84);
    expect(box.h).toBeCloseTo(0.32);
  });

  test("Fix for a box past the edge lands clear, never on the clipped slice's answer", () => {
    const zones = tiktok.zones.map((zone) => zone.rect);
    // Clear of the button rail, 84–116 % tall. Clipped to 84–100 % the solver said 75, where the
    // whole title spans 59–91 % and still sits under TikTok's caption at 76 %.
    const box = frameBox([px(30, 0.84 * 533, 200, 0.32 * 533)], frame)!;
    const anchor = nearestClearAnchorY({ box, anchorPct: 100, range: [0, 100], obstacles: zones });
    expect(anchor).toBe(59);
    const moved = { ...box, y: box.y + (anchor! - 100) / 100 };
    expect(moved.y).toBeGreaterThanOrEqual(0);
    expect(moved.y + moved.h).toBeLessThanOrEqual(1);
    expect(findPreviewCollisions({ title: moved }, tiktok)).toEqual([]);
  });

  test("pieces under a pixel are ignored and nothing drawn is no box", () => {
    expect(frameBox([px(10, 10, 0.5, 20)], frame)).toBeNull();
    expect(frameBox([], frame)).toBeNull();
  });
});
