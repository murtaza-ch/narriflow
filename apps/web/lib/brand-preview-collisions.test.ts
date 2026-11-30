import { describe, expect, test } from "bun:test";
import { LOGO_MARGIN } from "@narriflow/composition-plan";
import {
  collisionMessage,
  findPreviewCollisions,
  frameBox,
  freeLogoCell,
  logoRect,
  nearestClearAnchorY,
  rectsCollide,
} from "./brand-preview-collisions";
import { PLATFORM_LAYOUTS, PLATFORM_SAFE_ZONES, platformLayout, platformSafeZones, videoOnScreen, zoneMark, type FrameRect } from "./platform-safe-zones";

const tiktok = platformSafeZones("tiktok");
/** The plan's logo margin on a 1080 x 1920 export. */
const margin = { x: LOGO_MARGIN.xPx / 1080, y: LOGO_MARGIN.yPx / 1920 };

describe("platform safe zones", () => {
  test("every platform draws a top bar, a button rail and a caption block inside the frame", () => {
    expect(PLATFORM_SAFE_ZONES.map((platform) => platform.id)).toEqual(["tiktok", "reels", "shorts"]);
    for (const platform of PLATFORM_SAFE_ZONES) {
      const kinds = new Set(platform.zones.map((zone) => zone.kind));
      for (const kind of ["top", "rail", "caption", "edge"] as const) expect(kinds.has(kind)).toBe(true);
      // The cropped strips reach past the frame on purpose; the app's own zones sit inside it.
      for (const { rect } of platform.zones.filter((zone) => zone.kind !== "edge")) {
        expect(rect.w).toBeGreaterThan(0);
        expect(rect.h).toBeGreaterThan(0);
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.w).toBeLessThanOrEqual(1 + 1e-9);
        expect(rect.y + rect.h).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  test("each app fills its player and crops the sides: TikTok and Shorts above their tab bars, Reels to the bottom edge", () => {
    const crop = (id: string) => -videoOnScreen(PLATFORM_LAYOUTS.find((layout) => layout.id === id)!.player).x;
    const [tiktok, reels, shorts] = ["tiktok", "reels", "shorts"].map(crop);
    // Of the screen's width on each side: 9:16 at 90.2 %, 100 % and 88.5 % of an 852 pt tall, 393 pt wide screen.
    expect(tiktok).toBeCloseTo(0.05, 2);
    expect(reels).toBeCloseTo(0.11, 2);
    expect(shorts).toBeCloseTo(0.04, 2);
    // The cut strips, in fractions of the export's width.
    // The left strip ends where the screen starts showing the video.
    const edge = (id: "tiktok" | "reels" | "shorts") => { const rect = platformSafeZones(id).zones.find((zone) => zone.side === "left")!.rect; return rect.x + rect.w; };
    expect(edge("tiktok")).toBeCloseTo(0.045, 3);
    expect(edge("reels")).toBeCloseTo(0.09, 3);
    expect(edge("shorts")).toBeCloseTo(0.037, 3);
  });

  test("every measured control, in every captured layout, sits inside a zone", () => {
    // Ink bounds (left, top, right, bottom of the screen) from the 2026-11-29 iPhone captures.
    const measured: Record<"tiktok" | "reels" | "shorts", [number, number, number, number][]> = {
      tiktok: [
        [0.169, 0.083, 0.957, 0.118], // tabs and search
        [0.869, 0.441, 0.98, 0.495], // avatar
        [0.873, 0.84, 0.969, 0.885], // sound disc
        [0.038, 0.798, 0.339, 0.821], // handle
        [0.033, 0.716, 0.7, 0.757], // caption lifted by a playlist and feedback row
        [0.066, 0.818, 0.68, 0.83], // feedback labels
        [0.035, 0.873, 0.462, 0.889], // playlist row
        [0.03, 0.894, 0.97, 0.902], // progress track, to its right end
      ],
      reels: [
        [0.046, 0.087, 0.944, 0.111], // top bar
        [0.892, 0.437, 0.955, 0.52], // like, lifted by a feedback row
        [0.901, 0.838, 0.949, 0.85], // more
        [0.041, 0.786, 0.132, 0.829], // avatar
        [0.482, 0.736, 0.632, 0.764], // Follow lifted by a feedback row
        [0.127, 0.838, 0.828, 0.849], // feedback labels
        [0.041, 0.883, 0.96, 0.887], // progress line, to its right end
        [0.055, 0.904, 0.945, 0.974], // floating tab bar
      ],
      shorts: [
        [0.778, 0.086, 0.945, 0.108], // search and more
        [0.894, 0.472, 0.947, 0.494], // like
        [0.879, 0.824, 0.96, 0.861], // sound thumbnail
        [0.416, 0.756, 0.626, 0.793], // Subscribe above a music pill
        [0.043, 0.834, 0.834, 0.864], // music pill
        [0.0, 0.882, 1.0, 0.885], // progress line
      ],
    };
    const inside = (rect: FrameRect, [l, t, r, b]: [number, number, number, number]) =>
      l >= rect.x - 1e-9 && t >= rect.y - 1e-9 && r <= rect.x + rect.w + 1e-9 && b <= rect.y + rect.h + 1e-9;
    for (const [id, inks] of Object.entries(measured) as [keyof typeof measured, [number, number, number, number][]][]) {
      const { zones } = platformLayout(id);
      for (const ink of inks) {
        // A control may straddle two neighbouring zones (the progress track runs under the caption and the rail): each half must be covered.
        const [l, t, r, b] = ink;
        const split = zones.find((zone) => zone.kind === "rail")!.rect.x;
        const halves = ([[l, t, Math.min(r, split), b], [Math.max(l, split), t, r, b]] as [number, number, number, number][]).filter(([hl, , hr]) => hr > hl);
        for (const half of halves) expect({ id, ink: half, covered: zones.some((zone) => inside(zone.rect, half)) }).toEqual({ id, ink: half, covered: true });
      }
    }
  });

  test("an element dragged wholly off the frame still counts as cut off", () => {
    const [off] = findPreviewCollisions({ title: { x: -0.6, y: 0.3, w: 0.4, h: 0.05 } }, platformSafeZones("tiktok"));
    expect(off && zoneMark(off.zone)).toBe("edge-left");
  });

  test("a cut-off element marks only the side it is cut at", () => {
    const tiktok = platformSafeZones("tiktok");
    const [left] = findPreviewCollisions({ logo: { x: 0.01, y: 0.3, w: 0.15, h: 0.06 } }, tiktok);
    expect(zoneMark(left!.zone)).toBe("edge-left");
    const [right] = findPreviewCollisions({ logo: { x: 0.97, y: 0.3, w: 0.02, h: 0.05 } }, tiktok);
    expect(zoneMark(right!.zone)).toBe("edge-right");
  });

  test("the middle of the frame is clear on every platform", () => {
    const middle = { x: 0.1, y: 0.4, w: 0.7, h: 0.1 };
    for (const platform of PLATFORM_SAFE_ZONES) expect(findPreviewCollisions({ captions: middle }, platform)).toEqual([]);
  });

  test("an element past a cropped side is named as cut off", () => {
    const reels = platformSafeZones("reels");
    const collisions = findPreviewCollisions({ logo: { x: 0.02, y: 0.3, w: 0.15, h: 0.06 } }, reels);
    expect(collisions.map((collision) => collision.zone.kind)).toEqual(["edge"]);
    expect(collisionMessage(collisions[0]!, reels)).toBe("The logo is cut off at Reels' screen edge");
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
    // Anchored at 84 %, the box spans 80–88 %; TikTok's caption block can reach up to 78.7 % of the export.
    const box = { x: 0.15, y: 0.8, w: 0.6, h: 0.08 };
    const anchor = nearestClearAnchorY({ box, anchorPct: 84, range: [0, 100], obstacles: tiktok.zones.map((zone) => zone.rect) });
    expect(anchor).toBe(73);
    const moved = { ...box, y: box.y + (anchor! - 84) / 100 };
    expect(findPreviewCollisions({ captions: moved }, tiktok)).toEqual([]);
  });

  test("no clear position leaves the warning without a Fix", () => {
    const tall = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    expect(nearestClearAnchorY({ box: tall, anchorPct: 50, range: [0, 100], obstacles: tiktok.zones.map((zone) => zone.rect) })).toBeNull();
  });

  test("an anchor outside the allowed range is never offered", () => {
    const box = { x: 0.15, y: 0.8, w: 0.6, h: 0.08 };
    expect(nearestClearAnchorY({ box, anchorPct: 84, range: [82, 100], obstacles: tiktok.zones.map((zone) => zone.rect) })).toBeNull();
  });

  test("the plan's margin keeps a side logo clear of every app's crop", () => {
    for (const side of ["mid-left", "mid-right"] as const) {
      const logo = logoRect(side, { w: 0.1, h: 0.06 }, margin);
      for (const platform of PLATFORM_SAFE_ZONES) expect(findPreviewCollisions({ logo }, platform).filter((collision) => collision.zone.kind === "edge")).toEqual([]);
    }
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
    // Clear of the button rail, 84–116 % tall. Clipped to 84–100 % the solver would say 77, where the
    // whole title spans 61–93 % and still sits under TikTok's caption from 78.7 %.
    const box = frameBox([px(30, 0.84 * 533, 200, 0.32 * 533)], frame)!;
    const anchor = nearestClearAnchorY({ box, anchorPct: 100, range: [0, 100], obstacles: zones });
    expect(anchor).toBe(61);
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
