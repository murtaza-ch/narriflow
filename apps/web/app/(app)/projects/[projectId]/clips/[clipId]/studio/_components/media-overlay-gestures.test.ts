import { describe, expect, test } from "bun:test";
import { mediaOverlayGeometry } from "@narriflow/composition-plan";
import {
  cornerCursor,
  cornerScaleOverlay,
  cropButtonPlacement,
  dragOverlay,
  overlayFrame,
  rotateOverlay,
} from "./media-overlay-gestures";

const CANVAS = { width: 1080, height: 1920 };
const geometryAt = (rotationDeg: number, scale = 0.5) =>
  mediaOverlayGeometry({ canvas: CANVAS, source: { width: 1600, height: 900 }, centerXPct: 50, centerYPct: 40, scale, rotationDeg, crop: { x: 0, y: 0, width: 1, height: 1 } });

describe("dragging an overlay", () => {
  test("moves the centre by the pointer's travel, in percent of the frame", () => {
    expect(dragOverlay({ centerXPct: 20, centerYPct: 20, canvas: CANVAS }, { x: 108, y: 96 }, true)).toEqual({ centerXPct: 30, centerYPct: 25, guides: [] });
  });

  test("snaps the centre to the frame's centre lines and shows the guides", () => {
    const snapped = dragOverlay({ centerXPct: 40, centerYPct: 60, canvas: CANVAS }, { x: 0.09 * 1080, y: -0.085 * 1920 }, true);
    expect(snapped).toEqual({ centerXPct: 50, centerYPct: 50, guides: [{ axis: "x", position: 50 }, { axis: "y", position: 50 }] });
  });

  test("without snapping the centre lands where the pointer put it", () => {
    expect(dragOverlay({ centerXPct: 40, centerYPct: 60, canvas: CANVAS }, { x: 0.09 * 1080, y: -0.085 * 1920 }, false)).toEqual({ centerXPct: 49, centerYPct: 51.5, guides: [] });
  });

  test("dragging far off the frame keeps the centre between 0 and 100%", () => {
    expect(dragOverlay({ centerXPct: 90, centerYPct: 10, canvas: CANVAS }, { x: 5000, y: -9000 }, true)).toMatchObject({ centerXPct: 100, centerYPct: 0 });
    expect(dragOverlay({ centerXPct: 10, centerYPct: 90, canvas: CANVAS }, { x: -5000, y: 9000 }, false)).toMatchObject({ centerXPct: 0, centerYPct: 100 });
  });
});

describe("scaling from a corner", () => {
  for (const rotationDeg of [0, 30]) {
    test(`follows the pointer along the grabbed corner's diagonal at ${rotationDeg}°`, () => {
      const geometry = geometryAt(rotationDeg);
      const { center, corners } = overlayFrame(geometry);
      for (const corner of ["nw", "ne", "se", "sw"] as const) {
        const at = corners[corner];
        const start = { scale: 0.5, center, corner: at };
        // Half as far again from the centre along the diagonal: 1.5 times the scale.
        expect(cornerScaleOverlay(start, { x: center.x + (at.x - center.x) * 1.5, y: center.y + (at.y - center.y) * 1.5 })).toBe(0.75);
        // Pulled to half the distance: half the scale.
        expect(cornerScaleOverlay(start, { x: center.x + (at.x - center.x) * 0.5, y: center.y + (at.y - center.y) * 0.5 })).toBe(0.25);
        // The press itself changes nothing.
        expect(cornerScaleOverlay(start, at)).toBe(0.5);
      }
    });
  }

  test("at 30° the corners are the drawn rectangle turned about its centre", () => {
    const geometry = geometryAt(30);
    const { center, corners } = overlayFrame(geometry);
    const half = Math.hypot(geometry.size.width / 2, geometry.size.height / 2);
    for (const point of Object.values(corners)) expect(Math.hypot(point.x - center.x, point.y - center.y)).toBeCloseTo(half, 9);
    // The top-left corner turns clockwise: at 30° it sits above and right of where it was unrotated.
    const flat = overlayFrame(geometryAt(0)).corners.nw;
    expect(corners.nw.y).toBeLessThan(flat.y);
    expect(corners.nw.x).toBeGreaterThan(flat.x);
  });

  test("moving across the diagonal does not change the scale (measured in the rotated space)", () => {
    const { center, corners } = overlayFrame(geometryAt(30));
    const at = corners.se;
    const along = { x: at.x - center.x, y: at.y - center.y };
    const across = { x: -along.y * 0.4, y: along.x * 0.4 };
    expect(cornerScaleOverlay({ scale: 0.5, center, corner: at }, { x: at.x + across.x, y: at.y + across.y })).toBe(0.5);
  });

  test("stops at 0.05 and 2, also when the pointer crosses the centre", () => {
    const { center, corners } = overlayFrame(geometryAt(0));
    const start = { scale: 0.5, center, corner: corners.se };
    expect(cornerScaleOverlay(start, { x: center.x + (corners.se.x - center.x) * 10, y: center.y + (corners.se.y - center.y) * 10 })).toBe(2);
    expect(cornerScaleOverlay(start, center)).toBe(0.05);
    expect(cornerScaleOverlay(start, { x: corners.nw.x, y: corners.nw.y })).toBe(0.05);
  });

  test("an empty diagonal keeps the scale", () => {
    expect(cornerScaleOverlay({ scale: 1.2, center: { x: 5, y: 5 }, corner: { x: 5, y: 5 } }, { x: 50, y: 50 })).toBe(1.2);
  });
});

describe("turning with the rotate grip", () => {
  const center = { x: 500, y: 500 };
  const at = (degrees: number, distance = 200) => {
    const t = ((degrees - 90) * Math.PI) / 180;
    return { x: center.x + Math.cos(t) * distance, y: center.y + Math.sin(t) * distance };
  };

  test("straight up is 0°, clockwise is positive", () => {
    expect(rotateOverlay(center, at(0), { shift: false })).toBe(0);
    expect(rotateOverlay(center, at(30), { shift: false })).toBe(30);
    expect(rotateOverlay(center, at(-30), { shift: false })).toBe(-30);
    expect(rotateOverlay(center, at(120), { shift: false })).toBe(120);
  });

  test("snaps to 0, ±45, ±90 and 180 within 3°", () => {
    for (const snap of [0, 45, -45, 90, -90, 180]) {
      expect(rotateOverlay(center, at(snap + 2.9), { shift: false })).toBe(snap === -180 ? 180 : snap);
      expect(rotateOverlay(center, at(snap - 2.9), { shift: false })).toBe(snap);
      expect(rotateOverlay(center, at(snap + 3.5), { shift: false })).not.toBe(snap);
    }
    // Either side of the half turn lands on 180, never -180.
    expect(rotateOverlay(center, at(-178), { shift: false })).toBe(180);
    expect(rotateOverlay(center, at(178), { shift: false })).toBe(180);
  });

  test("with Shift turns in 15° steps", () => {
    expect(rotateOverlay(center, at(22), { shift: true })).toBe(15);
    expect(rotateOverlay(center, at(23), { shift: true })).toBe(30);
    expect(rotateOverlay(center, at(-52), { shift: true })).toBe(-45);
    expect(rotateOverlay(center, at(-173), { shift: true })).toBe(180);
    expect(rotateOverlay(center, at(97), { shift: true })).toBe(90);
  });

  test("normalised to (−180, 180] and kept to 0.1°", () => {
    expect(rotateOverlay(center, at(200), { shift: false })).toBe(-160);
    expect(rotateOverlay(center, at(-200), { shift: false })).toBe(160);
    expect(rotateOverlay(center, at(12.34), { shift: false })).toBe(12.3);
    // The bottom is the half turn.
    expect(rotateOverlay(center, { x: 500, y: 900 }, { shift: false })).toBe(180);
  });
});

describe("corner cursors", () => {
  test("unrotated corners use the diagonal cursors", () => {
    expect(cornerCursor("nw", 0)).toBe("nwse-resize");
    expect(cornerCursor("se", 0)).toBe("nwse-resize");
    expect(cornerCursor("ne", 0)).toBe("nesw-resize");
    expect(cornerCursor("sw", 0)).toBe("nesw-resize");
  });

  test("turn with the overlay to the nearest 45°", () => {
    expect(cornerCursor("se", 45)).toBe("ns-resize");
    expect(cornerCursor("se", 30)).toBe("ns-resize");
    expect(cornerCursor("se", 20)).toBe("nwse-resize");
    expect(cornerCursor("ne", 45)).toBe("ew-resize");
    expect(cornerCursor("nw", 90)).toBe("nesw-resize");
    expect(cornerCursor("nw", 180)).toBe("nwse-resize");
    expect(cornerCursor("sw", -45)).toBe("ns-resize");
  });
});

describe("the Crop button's place", () => {
  const preview = { width: 360, height: 640 };
  const button = { width: 72, height: 28 };

  test("centred under the overlay", () => {
    expect(cropButtonPlacement({ box: { left: 100, top: 100, width: 160, height: 90 }, preview, button, rotationDeg: 0, gap: 12 })).toEqual({ left: 144, top: 202 });
  });

  test("above it when the grip points down or there is no room below", () => {
    expect(cropButtonPlacement({ box: { left: 100, top: 100, width: 160, height: 90 }, preview, button, rotationDeg: 170, gap: 12 })).toEqual({ left: 144, top: 60 });
    expect(cropButtonPlacement({ box: { left: 100, top: 520, width: 160, height: 100 }, preview, button, rotationDeg: 0, gap: 12 })).toEqual({ left: 144, top: 480 });
  });

  test("always inside the preview, even for an overlay hanging off it or covering it", () => {
    expect(cropButtonPlacement({ box: { left: -300, top: 100, width: 200, height: 90 }, preview, button, rotationDeg: 0, gap: 12 })).toEqual({ left: 8, top: 202 });
    expect(cropButtonPlacement({ box: { left: 300, top: 100, width: 200, height: 90 }, preview, button, rotationDeg: 0, gap: 12 })).toEqual({ left: 280, top: 202 });
    expect(cropButtonPlacement({ box: { left: -50, top: -50, width: 460, height: 740 }, preview, button, rotationDeg: 0, gap: 12 })).toEqual({ left: 144, top: 604 });
  });
});
