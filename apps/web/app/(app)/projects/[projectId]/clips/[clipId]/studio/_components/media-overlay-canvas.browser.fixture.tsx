import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  type CompositionMediaOverlayPlaceholder,
  type CompositionMediaOverlayVisualLayer,
  mediaOverlayGeometry,
} from "@narriflow/composition-plan";
import { type StudioMediaOverlay, studioEditsSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";

/**
 * Ticket 20, mounted: the Media Overlay canvas chrome and the Crop dialog over real React, Chakra and
 * happy-dom, with ticket 18's commands faked (each call is recorded). Run through
 * `media-overlay-canvas.test.ts` in its own process, so these globals reach no other suite.
 */

const browser = new Window({ url: "http://localhost:3000/studio" });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  HTMLElement: browser.HTMLElement, HTMLButtonElement: browser.HTMLButtonElement, HTMLMediaElement: browser.HTMLMediaElement,
  HTMLCanvasElement: browser.HTMLCanvasElement, Element: browser.Element, Node: browser.Node, Event: browser.Event,
  MouseEvent: browser.MouseEvent, KeyboardEvent: browser.KeyboardEvent, FocusEvent: browser.FocusEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, CSS: browser.CSS,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
});
afterAll(() => browser.happyDOM.abort());

mock.module("./studio-shell", () => ({ useStudio: () => ({}) }));

const { createRoot } = await import("react-dom/client");
const { ChakraProvider } = await import("@chakra-ui/react");
const { system } = await import("@narriflow/ui/theme");
const { MediaOverlayCanvas, MEDIA_OVERLAY_CANVAS_COPY, useUnreachableOverlaySlices } = await import("./media-overlay-canvas");
const { MEDIA_OVERLAY_CROP_COPY } = await import("./media-overlay-crop-dialog");
const { mediaOverlayPreviewBox } = await import("./composition-preview-adapter");
const { PREVIEW_Z } = await import("./preview-stacking");
const { StudioMediaOverlays, MEDIA_OVERLAY_COPY } = await import("./media-overlay-layer");
const { overlayFrame } = await import("./media-overlay-gestures");
type Props = import("./media-overlay-canvas").MediaOverlayCanvasProps;
type MediaOverlayFile = import("./media-overlay-layer").MediaOverlayFile;

const CANVAS_9_16 = { width: 1080, height: 1920 };
const CANVAS = CANVAS_9_16;
const SCALE = 360 / 1080;
const SOURCE = { width: 1600, height: 900 };
/** The picture, target canvas and preview scale under test; a test may swap them (reset after each). */
let source: { width: number; height: number } = SOURCE;
let canvas: { width: number; height: number } = CANVAS;
let scale = SCALE;
let mediaKind: "image" | "video" = "image";
const FILE: MediaOverlayFile = { assetKey: "still:1", assetId: "a", url: "https://r2.example/still.png", thumbnailUrl: "https://r2.example/still-thumb.webp", accessFailed: false };
/** What the file resolver answers now; a test may change it and render again. */
let file: MediaOverlayFile | null = FILE;
/** Per-overlay answers (by overlay id) that win over `file`, for tests with several files. */
let filesByOverlay: Record<string, MediaOverlayFile> = {};
const STILL_ID = "0b7a54a1-6c3e-4b8f-9f6a-2d1c3e4f5a60";
const MISSING_ID = "1c8b65b2-7d4f-4c9a-8a7b-3e2d4f5a6b71";

function overlayOf(id: string, overrides: Partial<StudioMediaOverlay> = {}): StudioMediaOverlay {
  return studioEditsSchema.parse({
    mediaOverlays: [{
      id,
      asset: { kind: "visual_asset", id: "2d9c76c3-8e5a-4dab-9b8c-4f3e5a6b7c82", fingerprint: "f".repeat(64) },
      startSec: 0, endSec: 10, sourceStartSec: 0,
      centerXPct: 50, centerYPct: 40, scale: 0.5, rotationDeg: 30,
      crop: { x: 0, y: 0, width: 1, height: 1 },
      ...overrides,
    }],
  }).mediaOverlays[0]!;
}

const geometryOf = (overlay: StudioMediaOverlay) =>
  mediaOverlayGeometry({ canvas, source, centerXPct: overlay.centerXPct, centerYPct: overlay.centerYPct, scale: overlay.scale, rotationDeg: overlay.rotationDeg, crop: overlay.crop });

function layerOf(overlay: StudioMediaOverlay): CompositionMediaOverlayVisualLayer {
  return {
    id: `layer:media-overlay:${overlay.id}:9:16`,
    kind: "media-overlay",
    overlayId: overlay.id,
    mediaKind,
    sourceRef: `visual_asset:${overlay.id}`,
    activeRange: { startSec: 0, endSec: 10 },
    sourceStartSec: 0,
    loopDurationSec: null,
    geometry: geometryOf(overlay),
    audio: "none",
    destination: { x: 0, y: 0, width: canvas.width, height: canvas.height },
    zIndex: 28,
  } as CompositionMediaOverlayVisualLayer;
}

const placeholderOf = (overlay: StudioMediaOverlay): CompositionMediaOverlayPlaceholder => ({
  overlayId: overlay.id,
  targetId: "9:16",
  slices: [{ startSec: 0, endSec: 10 }],
  geometry: geometryOf(overlay),
});

type Call = { name: string; args: unknown[] };
const calls: Call[] = [];
const commands = {
  move: (...args: unknown[]) => void calls.push({ name: "move", args }),
  scale: (...args: unknown[]) => void calls.push({ name: "scale", args }),
  rotate: (...args: unknown[]) => void calls.push({ name: "rotate", args }),
  crop: (...args: unknown[]) => void calls.push({ name: "crop", args }),
  endCoalesce: () => void calls.push({ name: "endCoalesce", args: [] }),
} as unknown as NonNullable<Props["commands"]>;

let patchOverlay: (id: string, patch: Partial<StudioMediaOverlay>) => void = () => {};
/** Commands that also update the document, so the next render replans from what was committed. */
const liveCommands = {
  ...commands,
  move: (id: string, center: { centerXPct: number; centerYPct: number }, ...rest: unknown[]) => {
    calls.push({ name: "move", args: [id, center, ...rest] });
    patchOverlay(id, center);
  },
  scale: (id: string, value: number, ...rest: unknown[]) => {
    calls.push({ name: "scale", args: [id, value, ...rest] });
    patchOverlay(id, { scale: value });
  },
  rotate: (id: string, value: number, ...rest: unknown[]) => {
    calls.push({ name: "rotate", args: [id, value, ...rest] });
    patchOverlay(id, { rotationDeg: value });
  },
} as unknown as NonNullable<Props["commands"]>;

let root: Root | null = null;
let stage: HTMLElement;
let setSelected: (id: string | null) => void = () => {};

/**
 * The preview's video container: a painted wrapper per overlay (ticket 19's, or the real painter with
 * `painter: "real"`), then the canvas. `live` commands write the document and replan.
 */
function Harness(props: {
  overlays: StudioMediaOverlay[];
  missing?: StudioMediaOverlay[];
  writable: boolean;
  live?: boolean;
  painter?: "real";
  initialSelected?: string | null;
  onOpenCrop?: () => void;
  onRetryAccess?: (assetId: string) => void;
}) {
  const [selectedId, select] = useState<string | null>(props.initialSelected ?? null);
  const [patches, setPatches] = useState<Record<string, Partial<StudioMediaOverlay>>>({});
  setSelected = select;
  patchOverlay = (id, patch) => setPatches((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  const overlays = props.overlays.map((overlay) => ({ ...overlay, ...patches[overlay.id] }));
  const missing = props.missing ?? [];
  const layers = overlays.map(layerOf);
  const fileFor = (sourceRef: string) => filesByOverlay[sourceRef.slice("visual_asset:".length)] ?? file;
  // As in the Studio: the painter reports what it could not show, the canvas offers "Try again" for it.
  const { unreachable, report } = useUnreachableOverlaySlices();
  return (
    <ChakraProvider value={system}>
      <div data-testid="stage" style={{ position: "relative", width: "360px", height: "640px" }}>
        {props.painter === "real" ? (
          <StudioMediaOverlays
            layers={layers}
            placeholders={missing.map(placeholderOf)}
            scale={scale}
            currentTime={2}
            editedDurationSec={10}
            isPlaying={false}
            fileFor={fileFor}
            onUnreachableChange={report}
          />
        ) : (
          [...overlays, ...missing].map((overlay) => {
            const box = mediaOverlayPreviewBox(geometryOf(overlay), scale).wrapper;
            return (
              <div
                key={overlay.id}
                data-media-overlay-id={overlay.id}
                style={{ position: "absolute", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, transform: `rotate(${box.rotationDeg}deg)` }}
              />
            );
          })
        )}
        <MediaOverlayCanvas
          layers={layers}
          placeholders={missing.map(placeholderOf)}
          canvas={canvas}
          scale={scale}
          currentTime={2}
          editedDurationSec={10}
          fileFor={fileFor}
          overlays={[...overlays, ...missing]}
          selectedId={selectedId}
          onSelect={select}
          commands={props.writable ? (props.live ? liveCommands : commands) : null}
          {...(props.onOpenCrop ? { onOpenCrop: props.onOpenCrop } : {})}
          {...(props.onRetryAccess ? { onRetryAccess: props.onRetryAccess } : {})}
          unreachable={unreachable}
        />
      </div>
    </ChakraProvider>
  );
}

async function render(props: Parameters<typeof Harness>[0]) {
  await act(async () => {
    root ??= createRoot(stage);
    root.render(<Harness {...props} />);
  });
}

beforeAll(() => {
  stage = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.append(stage as never);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  calls.length = 0;
  source = SOURCE;
  canvas = CANVAS;
  scale = SCALE;
  mediaKind = "image";
  file = FILE;
  filesByOverlay = {};
  stage.replaceChildren();
  for (const node of [...browser.document.body.children]) if (node !== (stage as never)) node.remove();
});

function pointer(type: string, init: { clientX: number; clientY: number; pointerId?: number; shiftKey?: boolean; altKey?: boolean }) {
  const { pointerId = 1, ...rest } = init;
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, ...rest });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}
const q = <T extends Element = HTMLElement>(selector: string) => browser.document.querySelector(selector) as unknown as T | null;
const hit = (id: string) => q(`[data-media-overlay-hit="${id}"]`);
const painted = (id: string) => q(`[data-media-overlay-id="${id}"]`);
const frame = () => q("[data-media-overlay-frame]");
const cropButton = () => q<HTMLButtonElement>("[data-media-overlay-crop-button]");
const dialog = () => q("[data-media-overlay-crop-dialog]");
const press = async (element: Element | null, at = { clientX: 180, clientY: 240 }) => {
  await act(async () => {
    element!.dispatchEvent(pointer("pointerdown", at) as never);
  });
};
const release = async (at = { clientX: 180, clientY: 240 }) => {
  await act(async () => {
    browser.dispatchEvent(pointer("pointerup", at));
  });
};
const moveTo = async (at: { clientX: number; clientY: number; shiftKey?: boolean; altKey?: boolean }) => {
  await act(async () => {
    browser.dispatchEvent(pointer("pointermove", at));
  });
};
const click = async (element: Element | null) => {
  await act(async () => {
    (element as unknown as HTMLElement).click();
  });
  // Let Zag's machine settle (open/close transitions run on timers).
  await act(async () => {
    await new Promise((resolve) => browser.setTimeout(resolve, 20));
  });
};
const key = async (target: Element | Window, name: string) => {
  await act(async () => {
    target.dispatchEvent(new browser.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }) as never);
  });
  await act(async () => {
    await new Promise((resolve) => browser.setTimeout(resolve, 20));
  });
};

describe("selecting", () => {
  test("pressing an overlay selects it; a press on empty canvas deselects; the frame turns with it", async () => {
    const still = overlayOf(STILL_ID);
    await render({ overlays: [still], writable: true });
    expect(frame()).toBeNull();
    await press(hit(STILL_ID));
    await release();
    expect(frame()?.dataset.mediaOverlayFrame).toBe(STILL_ID);
    expect(frame()?.style.transform).toBe("rotate(30deg)");
    expect(hit(STILL_ID)?.getAttribute("aria-pressed")).toBe("true");
    expect(browser.document.activeElement).toBe(hit(STILL_ID) as never);
    expect(q('[data-media-overlay-grip="se"]')).not.toBeNull();
    expect(q("[data-rotate-handle]")).not.toBeNull();
    expect(cropButton()?.getAttribute("aria-label")).toBe(MEDIA_OVERLAY_CANVAS_COPY.crop);
    // A press on the empty video (the stage itself) deselects.
    await press(q('[data-testid="stage"]'));
    expect(frame()).toBeNull();
    expect(calls).toEqual([]);
  });

  test("the hit area sits at the painted overlays' level after them (so under text), the frame and grips over everything drawn (z 75)", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    expect(q("[data-media-overlay-canvas]")?.style.zIndex).toBe(String(PREVIEW_Z.mediaOverlay));
    expect(PREVIEW_Z.mediaOverlay).toBeGreaterThan(PREVIEW_Z.insertedScene);
    expect(q("[data-media-overlay-chrome]")?.style.zIndex).toBe(String(PREVIEW_Z.mediaOverlayFrame));
  });

  test("Enter on a focused overlay selects it", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true });
    await key(hit(STILL_ID)!, "Enter");
    expect(frame()).not.toBeNull();
  });

  test("read-only: selectable, but no grips, no rotate grip and no Crop", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: false });
    await press(hit(STILL_ID));
    await moveTo({ clientX: 260, clientY: 300 });
    await release({ clientX: 260, clientY: 300 });
    expect(frame()).not.toBeNull();
    expect(q("[data-media-overlay-grip]")).toBeNull();
    expect(q("[data-rotate-handle]")).toBeNull();
    expect(cropButton()).toBeNull();
    expect(calls).toEqual([]);
  });

  test("a Missing file placeholder can be selected and moved but has no Crop", async () => {
    const gone = overlayOf(MISSING_ID, { rotationDeg: -20 });
    await render({ overlays: [], missing: [gone], writable: true });
    await press(hit(MISSING_ID));
    expect(hit(MISSING_ID)?.getAttribute("aria-pressed")).toBe("true");
    expect(q("[data-media-overlay-grip]")).not.toBeNull();
    expect(cropButton()).toBeNull();
    await moveTo({ clientX: 216, clientY: 240 });
    await release({ clientX: 216, clientY: 240 });
    expect(calls.map((call) => call.name)).toEqual(["move", "endCoalesce"]);
  });
});

describe("gestures", () => {
  test("a drag paints imperatively and commits once on release, with snap guides", async () => {
    const still = overlayOf(STILL_ID, { centerXPct: 40 });
    await render({ overlays: [still], writable: true });
    await press(hit(STILL_ID));
    // 36 preview px = 108 canvas px = 10% of the width: 40% → 50%, which snaps to the centre line.
    await moveTo({ clientX: 186, clientY: 240 });
    await moveTo({ clientX: 215, clientY: 240 });
    expect(painted(STILL_ID)?.style.transform).toMatch(/^translate\(/);
    expect(calls).toEqual([]);
    // One guide (the vertical centre line) between the painted wrapper and the canvas: rendered once, on the snap.
    const stageEl = q('[data-testid="stage"]')!;
    expect(stageEl.children.length).toBe(4);
    await release({ clientX: 215, clientY: 240 });
    expect(stageEl.children.length).toBe(3);
    expect(calls).toEqual([
      { name: "move", args: [STILL_ID, { centerXPct: 50, centerYPct: 40 }, "canvas"] },
      { name: "endCoalesce", args: [] },
    ]);
    // The painted wrapper is handed back to React's own transform.
    expect(painted(STILL_ID)?.style.transform).toBe("rotate(30deg)");
  });

  test("a press without travel only selects", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true });
    await press(hit(STILL_ID));
    await moveTo({ clientX: 181, clientY: 241 });
    await release({ clientX: 181, clientY: 241 });
    expect(calls).toEqual([]);
  });

  test("Escape during a drag cancels it with no document change and keeps the selection", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true });
    await press(hit(STILL_ID));
    await moveTo({ clientX: 260, clientY: 300 });
    expect(painted(STILL_ID)?.style.transform).toMatch(/^translate\(/);
    let shellSaw = false;
    const shell = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) shellSaw = true;
    };
    browser.addEventListener("keydown", shell as never);
    await key(browser.document.body as never, "Escape");
    browser.removeEventListener("keydown", shell as never);
    expect(shellSaw).toBe(false);
    expect(painted(STILL_ID)?.style.transform).toBe("rotate(30deg)");
    await release({ clientX: 260, clientY: 300 });
    expect(calls).toEqual([]);
    expect(frame()).not.toBeNull();
  });

  test("a cancelled pointer (released outside, capture lost) drops the gesture cleanly", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true });
    await press(hit(STILL_ID));
    await moveTo({ clientX: 900, clientY: 900 });
    await act(async () => {
      browser.dispatchEvent(pointer("pointercancel", { clientX: 900, clientY: 900 }));
    });
    expect(calls).toEqual([]);
    expect(painted(STILL_ID)?.style.transform).toBe("rotate(30deg)");
    // The next gesture starts fresh.
    await press(hit(STILL_ID));
    await moveTo({ clientX: 200, clientY: 240 });
    await release({ clientX: 200, clientY: 240 });
    expect(calls.map((call) => call.name)).toEqual(["move", "endCoalesce"]);
  });

  test("a corner grip scales about the centre, one command on release", async () => {
    const still = overlayOf(STILL_ID, { rotationDeg: 0 });
    await render({ overlays: [still], writable: true, initialSelected: STILL_ID });
    const box = mediaOverlayPreviewBox(geometryOf(still), SCALE).wrapper;
    const centre = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const corner = { x: box.left + box.width, y: box.top + box.height };
    await press(q('[data-media-overlay-grip="se"]'), { clientX: corner.x, clientY: corner.y });
    await moveTo({ clientX: centre.x + (corner.x - centre.x) * 1.5, clientY: centre.y + (corner.y - centre.y) * 1.5 });
    // The committed geometry at 0.75: 810 × 456 canvas px from 540 × 304.
    const next = mediaOverlayPreviewBox(geometryOf({ ...still, scale: 0.75 }), SCALE).wrapper;
    expect(painted(STILL_ID)?.style.transform).toContain(`scale(${next.width / box.width}, ${next.height / box.height})`);
    expect(frame()?.style.width).toBe(`${next.width}px`);
    expect(cropButton()?.style.visibility).toBe("hidden");
    await release({ clientX: centre.x + (corner.x - centre.x) * 1.5, clientY: centre.y + (corner.y - centre.y) * 1.5 });
    expect(calls).toEqual([{ name: "scale", args: [STILL_ID, 0.75, "canvas"] }, { name: "endCoalesce", args: [] }]);
    expect(cropButton()?.style.visibility).toBe("");
  });

  test("the rotate grip turns it with a readout, snapping; a double-click resets to 0°", async () => {
    const still = overlayOf(STILL_ID, { rotationDeg: 30 });
    await render({ overlays: [still], writable: true, initialSelected: STILL_ID });
    const g = geometryOf(still);
    const centre = { x: (g.box.x + g.box.width / 2) * SCALE, y: (g.box.y + g.box.height / 2) * SCALE };
    await press(q("[data-rotate-handle]"), { clientX: centre.x, clientY: centre.y - 100 });
    // 44° clockwise from straight up snaps to 45°.
    const t = ((44 - 90) * Math.PI) / 180;
    await moveTo({ clientX: centre.x + Math.cos(t) * 100, clientY: centre.y + Math.sin(t) * 100 });
    expect(q("[data-media-overlay-angle]")?.textContent).toBe("45°");
    expect(q("[data-media-overlay-angle]")?.style.display).toBe("block");
    expect(painted(STILL_ID)?.style.transform).toContain("rotate(45deg)");
    await release({ clientX: centre.x + Math.cos(t) * 100, clientY: centre.y + Math.sin(t) * 100 });
    expect(calls).toEqual([{ name: "rotate", args: [STILL_ID, 45, "canvas"] }, { name: "endCoalesce", args: [] }]);
    expect(q("[data-media-overlay-angle]")?.style.display).toBe("none");
    calls.length = 0;
    await act(async () => {
      q("[data-rotate-handle]")!.dispatchEvent(new browser.MouseEvent("dblclick", { bubbles: true }) as never);
    });
    expect(calls).toEqual([{ name: "rotate", args: [STILL_ID, 0] }, { name: "endCoalesce", args: [] }]);
  });

  test("corner cursors turn with the overlay", async () => {
    await render({ overlays: [overlayOf(STILL_ID, { rotationDeg: 45 })], writable: true, initialSelected: STILL_ID });
    const grip = q('[data-media-overlay-grip="se"]')!;
    expect(browser.getComputedStyle(grip as never).cursor).toBe("ns-resize");
  });
});

describe("the Crop dialog", () => {
  test("opens on the whole picture with the saved box, pauses playback, and Apply crops once", async () => {
    const paused: number[] = [];
    const cropped = overlayOf(STILL_ID, { crop: { x: 0.25, y: 0, width: 0.5, height: 1 } });
    await render({ overlays: [cropped], writable: true, initialSelected: STILL_ID, onOpenCrop: () => paused.push(1) });
    await click(cropButton());
    expect(paused).toEqual([1]);
    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain(MEDIA_OVERLAY_CROP_COPY.title);
    const box = q("[data-media-overlay-crop-box]")!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(["25%", "0%", "50%", "100%"]);
    // The stage is the whole picture's shape.
    expect(q("[data-media-overlay-crop-stage]")?.style.aspectRatio).toBe("1600 / 900");
    // An arrow key moves the box by 1%, and the Studio never sees it.
    let shellSaw = false;
    const shell = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) shellSaw = true;
    };
    browser.addEventListener("keydown", shell as never);
    await key(box, "ArrowRight");
    browser.removeEventListener("keydown", shell as never);
    expect(shellSaw).toBe(false);
    expect(box.style.left).toBe("26%");
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.apply) as never);
    expect(calls).toEqual([
      { name: "crop", args: [STILL_ID, { x: 0.26, y: 0, width: 0.5, height: 1 }, { canvas: CANVAS, source: SOURCE }] },
    ]);
    expect(dialog()).toBeNull();
  });

  test("Reset shows the whole picture without saving; Apply then saves the whole picture", async () => {
    await render({ overlays: [overlayOf(STILL_ID, { crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } })], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.reset) as never);
    expect(calls).toEqual([]);
    const box = q("[data-media-overlay-crop-box]")!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(["0%", "0%", "100%", "100%"]);
    expect(q("[data-media-overlay-crop-dialog]")?.textContent).toContain("Original");
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.apply) as never);
    expect(calls).toEqual([{ name: "crop", args: [STILL_ID, { x: 0, y: 0, width: 1, height: 1 }, { canvas: CANVAS, source: SOURCE }] }]);
  });

  test("Apply with an unchanged box closes and makes no undo step", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.apply) as never);
    expect(calls).toEqual([]);
    expect(dialog()).toBeNull();
  });

  test("dragging the box paints it and commits on release; close discards and focus returns to Crop", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    const handle = q('[data-crop-handle="e"]')!;
    // happy-dom lays nothing out: give the stage a size.
    const stageEl = q("[data-media-overlay-crop-stage]")!;
    stageEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 225, right: 400, bottom: 225, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => {
      handle.dispatchEvent(pointer("pointerdown", { clientX: 400, clientY: 112 }) as never);
      handle.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 112 }) as never);
    });
    expect(q("[data-media-overlay-crop-box]")?.style.width).toBe("50%");
    await act(async () => {
      handle.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 112 }) as never);
    });
    expect(q("[data-media-overlay-crop-box]")?.style.width).toBe("50%");
    // The box no longer matches the picture's shape: Custom.
    expect(dialog()?.textContent).toContain("Custom");
    await click(q(`[aria-label="${MEDIA_OVERLAY_CROP_COPY.close}"]`));
    expect(dialog()).toBeNull();
    expect(calls).toEqual([]);
    expect(browser.document.activeElement).toBe(cropButton() as never);
  });

  test("Escape discards the crop and does not deselect the overlay", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    let shellSaw = false;
    const shell = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) shellSaw = true;
    };
    browser.addEventListener("keydown", shell as never);
    await key(q("[data-media-overlay-crop-box]")!, "Escape");
    browser.removeEventListener("keydown", shell as never);
    expect(dialog()).toBeNull();
    expect(shellSaw).toBe(false);
    expect(frame()).not.toBeNull();
    expect(calls).toEqual([]);
  });

  test("the overlay is deleted while the dialog is open: the dialog closes without error", async () => {
    const still = overlayOf(STILL_ID);
    await render({ overlays: [still], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    expect(dialog()).not.toBeNull();
    await render({ overlays: [], writable: true, initialSelected: STILL_ID });
    await act(async () => {
      setSelected(null);
    });
    expect(dialog()).toBeNull();
    expect(calls).toEqual([]);
  });

  test("a ratio a narrow picture cannot hold is disabled with its reason", async () => {
    const still = overlayOf(STILL_ID);
    await render({ overlays: [still], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    // 1600 × 900 allows every ratio.
    const options = [...browser.document.querySelectorAll("[data-testid='media-overlay-crop-aspect'] option")] as unknown as HTMLOptionElement[];
    expect(options.map((option) => option.value)).toEqual(["custom", "original", "1:1", "9:16", "16:9", "4:5", "4:3"]);
    expect(options.every((option) => !option.disabled)).toBe(true);
  });
  test("on a 2000 × 60 picture, 9:16 and 4:5 are disabled with the reason; 16:9 and Original stay", async () => {
    source = { width: 2000, height: 60 };
    await render({ overlays: [overlayOf(STILL_ID, { rotationDeg: 0 })], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    const options = [...browser.document.querySelectorAll("[data-testid='media-overlay-crop-aspect'] option")] as unknown as HTMLOptionElement[];
    const disabled = options.filter((option) => option.disabled).map((option) => option.value);
    expect(disabled).toContain("9:16");
    expect(disabled).toContain("4:5");
    expect(disabled).not.toContain("16:9");
    expect(disabled).not.toContain("original");
    expect(disabled).not.toContain("custom");
    const item = q('[title="This picture is too short for 9:16."]');
    expect(item).not.toBeNull();
  });

  test("choosing a ratio fits the largest box of it and Apply saves that", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    await click(browser.document.querySelector("[data-media-overlay-crop-dialog] button[aria-labelledby='media-overlay-crop-aspect']") as never);
    const item = [...browser.document.querySelectorAll("[data-part='item']")].find((candidate) => candidate.textContent === "9:16");
    await click((item ?? null) as never);
    const box = q("[data-media-overlay-crop-box]")!;
    expect(box.style.height).toBe("100%");
    expect(Number.parseFloat(box.style.width)).toBeCloseTo((9 / 16) * (900 / 1600) * 100, 3);
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.apply) as never);
    expect(calls[0]?.name).toBe("crop");
  });

  test("a video this browser cannot decode keeps Crop; the dialog says so and the crop still applies", async () => {
    mediaKind = "video";
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    expect(cropButton()).not.toBeNull();
    await click(cropButton());
    await act(async () => {
      q("[data-media-overlay-crop-stage] video")!.dispatchEvent(new browser.Event("error") as never);
    });
    expect(q("[data-media-overlay-crop-stage]")?.textContent).toContain(MEDIA_OVERLAY_CROP_COPY.previewUnavailable);
    // The whole picture opens on Original, so the west handle keeps that ratio, centred vertically.
    const stageEl = q("[data-media-overlay-crop-stage]")!;
    stageEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 225, right: 400, bottom: 225, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const handle = q('[data-crop-handle="w"]')!;
    await act(async () => {
      handle.dispatchEvent(pointer("pointerdown", { clientX: 0, clientY: 112 }) as never);
      handle.dispatchEvent(pointer("pointermove", { clientX: 100, clientY: 112 }) as never);
      handle.dispatchEvent(pointer("pointerup", { clientX: 100, clientY: 112 }) as never);
    });
    await click([...browser.document.querySelectorAll("button")].find((button) => button.textContent === MEDIA_OVERLAY_CROP_COPY.apply) as never);
    expect(calls).toEqual([{ name: "crop", args: [STILL_ID, { x: 0.25, y: 0.125, width: 0.75, height: 0.75 }, { canvas: CANVAS, source: SOURCE }] }]);
  });
});


// ─── Review fixes (Sol's ticket 20 review, findings 1–6) ─────────────────────────────────────────

const OTHER_ID = "4d9e87d4-9f6b-4c1d-8e2f-5a6b7c8d9e03";

/** A painted box as drawn: centre, size and angle, from its style plus any gesture transform about its centre. */
function drawn(element: HTMLElement | null) {
  const style = element!.style;
  const [left, top, width, height] = [style.left, style.top, style.width, style.height].map((value) => Number.parseFloat(value));
  const translate = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(style.transform);
  const rotate = /rotate\(([-\d.e]+)deg\)/.exec(style.transform);
  const stretch = /scale\(([-\d.e]+), ([-\d.e]+)\)/.exec(style.transform);
  const [sx, sy] = stretch ? [Number(stretch[1]), Number(stretch[2])] : [1, 1];
  return {
    cx: left! + width! / 2 + (translate ? Number(translate[1]) : 0),
    cy: top! + height! / 2 + (translate ? Number(translate[2]) : 0),
    width: width! * sx,
    height: height! * sy,
    rotationDeg: rotate ? Number(rotate[1]) : 0,
  };
}

/** happy-dom keeps style lengths to 6 decimals, so "the same" is within 1e-4 preview px (the review's jumps were 5+ px). */
function expectSameBox(actual: ReturnType<typeof drawn>, expected: ReturnType<typeof drawn>, label: string) {
  for (const field of ["cx", "cy", "width", "height", "rotationDeg"] as const) {
    if (Math.abs(actual[field] - expected[field]) > 1e-4) throw new Error(`${label}: ${field} drawn ${actual[field]} while dragging, ${expected[field]} after commit`);
  }
}

async function remount() {
  await act(async () => root?.unmount());
  root = null;
  calls.length = 0;
  stage.replaceChildren();
}

function keyEvent(init: KeyboardEventInit) {
  return new browser.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent;
}
async function dispatchKey(target: Element, init: KeyboardEventInit) {
  const event = keyEvent(init);
  await act(async () => {
    target.dispatchEvent(event as never);
  });
  return event;
}
const buttonByText = (text: string) => [...browser.document.querySelectorAll("button")].find((button) => button.textContent === text) as unknown as HTMLElement;
const percentOf = (value: string | undefined) => Number.parseFloat(value ?? "") / 100;

describe("finding 1: what a gesture draws is what the committed plan draws", () => {
  const TARGETS = [CANVAS_9_16, { width: 1080, height: 1080 }, { width: 1920, height: 1080 }];
  const SOURCES = [{ width: 2000, height: 60 }, { width: 60, height: 2000 }, { width: 1600, height: 900 }];

  test("corner scale from 0.05, every target, two preview widths, extreme shapes, 0° and 30°", async () => {
    let cases = 0;
    for (const target of TARGETS) {
      for (const previewWidth of [360, 523]) {
        for (const picture of SOURCES) {
          for (const rotationDeg of [0, 30]) {
            for (const reach of [6, 40]) {
              await remount();
              canvas = target;
              scale = previewWidth / target.width;
              source = picture;
              const still = overlayOf(STILL_ID, { scale: 0.05, rotationDeg, centerXPct: 50, centerYPct: 50 });
              await render({ overlays: [still], writable: true, live: true, initialSelected: STILL_ID });
              const { center, corners } = overlayFrame(geometryOf(still));
              const corner = corners.se;
              await press(q('[data-media-overlay-grip="se"]'), { clientX: corner.x * scale, clientY: corner.y * scale });
              const to = { clientX: (center.x + (corner.x - center.x) * reach) * scale, clientY: (center.y + (corner.y - center.y) * reach) * scale };
              await moveTo(to);
              const whileDragging = { painted: drawn(painted(STILL_ID)), frame: drawn(frame()) };
              await release(to);
              const label = `${target.width}×${target.height} @${previewWidth}px, ${picture.width}×${picture.height}, ${rotationDeg}°, ×${reach}`;
              expect(calls[0]?.name, label).toBe("scale");
              expectSameBox(whileDragging.painted, drawn(painted(STILL_ID)), `${label} (painted)`);
              expectSameBox(whileDragging.frame, drawn(frame()), `${label} (frame)`);
              expectSameBox(whileDragging.painted, whileDragging.frame, `${label} (painted vs frame)`);
              cases += 1;
            }
          }
        }
      }
    }
    expect(cases).toBe(72);
  }, 60_000);

  test("move and rotate also draw the committed box on every target", async () => {
    for (const target of TARGETS) {
      for (const kind of ["move", "rotate"] as const) {
        await remount();
        canvas = target;
        scale = 360 / target.width;
        source = { width: 2000, height: 60 };
        const still = overlayOf(STILL_ID, { scale: 0.3, rotationDeg: 30, centerXPct: 47, centerYPct: 53 });
        await render({ overlays: [still], writable: true, live: true, initialSelected: STILL_ID });
        const { center } = overlayFrame(geometryOf(still));
        let to: { clientX: number; clientY: number };
        if (kind === "move") {
          await press(hit(STILL_ID), { clientX: 100, clientY: 100 });
          to = { clientX: 137.3, clientY: 81.7 };
        } else {
          await press(q("[data-rotate-handle]"), { clientX: center.x * scale, clientY: center.y * scale - 60 });
          const t = ((71 - 90) * Math.PI) / 180;
          to = { clientX: center.x * scale + Math.cos(t) * 60, clientY: center.y * scale + Math.sin(t) * 60 };
        }
        await moveTo(to);
        const whileDragging = { painted: drawn(painted(STILL_ID)), frame: drawn(frame()) };
        await release(to);
        const label = `${kind} on ${target.width}×${target.height}`;
        expect(calls[0]?.name, label).toBe(kind);
        expectSameBox(whileDragging.painted, drawn(painted(STILL_ID)), `${label} (painted)`);
        expectSameBox(whileDragging.frame, drawn(frame()), `${label} (frame)`);
      }
    }
  });
});

/** A positioned box (preview px, from its inline style) holds a point, in the box's own turned frame. */
function holds(element: Element, point: { x: number; y: number }) {
  const box = drawn(element as unknown as HTMLElement);
  const angle = (-box.rotationDeg * Math.PI) / 180;
  const dx = point.x - box.cx;
  const dy = point.y - box.cy;
  const u = dx * Math.cos(angle) - dy * Math.sin(angle);
  const v = dx * Math.sin(angle) + dy * Math.cos(angle);
  return Math.abs(u) <= box.width / 2 + 1e-6 && Math.abs(v) <= box.height / 2 + 1e-6;
}

/** The four corners of a positioned box, in preview px. */
function cornersOf(element: Element) {
  const box = drawn(element as unknown as HTMLElement);
  const angle = (box.rotationDeg * Math.PI) / 180;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const u = (sx! * box.width) / 2;
    const v = (sy! * box.height) / 2;
    return { x: box.cx + u * Math.cos(angle) - v * Math.sin(angle), y: box.cy + u * Math.sin(angle) + v * Math.cos(angle) };
  });
}

/**
 * Which canvas surface a press at `point` reaches, by the browser's rule for these siblings: one stacking
 * level (no z-index of their own), so the last in document order whose box holds the point wins. A
 * "Try again" fill takes the pointer only on its button; happy-dom does no layout, so its whole box
 * stands in for the button (a superset, which only makes covering it harder).
 */
function surfaceAt(point: { x: number; y: number }) {
  const surfaces = [...q("[data-media-overlay-canvas]")!.children];
  for (const surface of surfaces) expect((surface as unknown as HTMLElement).style.zIndex).toBe("");
  return surfaces.reverse().find((surface) => holds(surface, point)) ?? null;
}

describe("finding 9: the canvas owns every pointer surface, one overlay after another", () => {
  test("a failed overlay: the painter dims it, the canvas's recovery sits right after its hit area and retries without selecting", async () => {
    file = { ...FILE, accessFailed: true };
    const retried: string[] = [];
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    const painterRoot = q('[data-testid="media-overlays"]')!;
    const canvasRoot = q("[data-media-overlay-canvas]")!;
    // Same stacking level, the canvas mounted after the painter: every canvas surface is over every painted one.
    expect(painterRoot.parentElement).toBe(canvasRoot.parentElement);
    expect(canvasRoot.style.zIndex).toBe(painterRoot.style.zIndex);
    expect(painterRoot.compareDocumentPosition(canvasRoot as never) & 4).toBe(4);
    expect(painterRoot.style.pointerEvents).toBe("none");
    // The painter draws neither the note nor a button: the canvas's recovery is the only copy.
    expect(painted(STILL_ID)?.textContent).not.toContain(MEDIA_OVERLAY_COPY.accessFailed);
    expect(painted(STILL_ID)?.querySelector("button")).toBeNull();
    // The canvas's recovery: right after this overlay's hit area, on the same box.
    const fill = q(`[data-media-overlay-retry="${STILL_ID}"]`)!;
    expect(fill.previousElementSibling).toBe(hit(STILL_ID) as never);
    expect(drawn(fill)).toEqual(drawn(hit(STILL_ID)));
    const retry = fill.querySelector("button") as unknown as HTMLElement;
    expect(retry.textContent).toBe(MEDIA_OVERLAY_COPY.retry);
    expect(browser.getComputedStyle(retry as never).pointerEvents).toBe("auto");
    expect(browser.getComputedStyle(fill as never).pointerEvents).toBe("none");
    // Nothing covers it: a press at the overlay's centre reaches the Try again fill.
    const box = drawn(hit(STILL_ID));
    expect(surfaceAt({ x: box.cx, y: box.cy })).toBe(fill as never);
    // Pressing it neither selects nor drags; its click retries through the one resolver.
    await press(retry);
    await click(retry);
    expect(retried).toEqual(["a"]);
    expect(frame()).toBeNull();
    // Enter on it is its own (the hit area's Enter would select instead).
    expect((await dispatchKey(retry, { key: "Enter" })).defaultPrevented).toBe(false);
    expect(frame()).toBeNull();
    // The rest of the box is still the hit area's: it selects and drags, and Try again follows the drag.
    await press(hit(STILL_ID));
    expect(frame()?.dataset.mediaOverlayFrame).toBe(STILL_ID);
    await moveTo({ clientX: 220, clientY: 240 });
    expect(drawn(fill)).toEqual(drawn(hit(STILL_ID)));
    await release({ clientX: 220, clientY: 240 });
    expect(calls.map((call) => call.name)).toEqual(["move", "endCoalesce"]);
    // Pressing Try again while selected keeps the selection.
    await press(retry);
    await click(retry);
    expect(retried).toEqual(["a", "a"]);
    expect(frame()?.dataset.mediaOverlayFrame).toBe(STILL_ID);
  });

  test("a failed overlay under a later, larger ready one: a press over the hidden Try again selects the top overlay", async () => {
    const a = overlayOf(STILL_ID, { scale: 0.2 });
    const b = overlayOf(OTHER_ID, { scale: 0.6 });
    filesByOverlay = { [STILL_ID]: { ...FILE, accessFailed: true }, [OTHER_ID]: { ...FILE, assetId: "b", assetKey: "still:2" } };
    const retried: string[] = [];
    await render({ overlays: [a, b], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    const fillA = q(`[data-media-overlay-retry="${STILL_ID}"]`)!;
    expect(q(`[data-media-overlay-retry="${OTHER_ID}"]`)).toBeNull();
    // Document order: A's hit area, A's Try again, then B's hit area over both.
    const order = [...q("[data-media-overlay-canvas]")!.children];
    expect(order).toEqual([hit(STILL_ID), fillA, hit(OTHER_ID)] as never);
    // B (ready) covers A's whole Try again box.
    expect(painted(OTHER_ID)?.textContent).not.toContain(MEDIA_OVERLAY_COPY.accessFailed);
    for (const corner of cornersOf(fillA)) expect(holds(hit(OTHER_ID)!, corner)).toBe(true);
    // So a press where A's button is drawn reaches B's hit area: it selects and drags B, and retries nothing.
    const centre = drawn(fillA);
    const under = surfaceAt({ x: centre.cx, y: centre.cy });
    expect(under).toBe(hit(OTHER_ID) as never);
    await press(under, { clientX: centre.cx, clientY: centre.cy });
    expect(frame()?.dataset.mediaOverlayFrame).toBe(OTHER_ID);
    await moveTo({ clientX: centre.cx + 30, clientY: centre.cy });
    expect(painted(OTHER_ID)?.style.transform).toMatch(/^translate\(/);
    await release({ clientX: centre.cx + 30, clientY: centre.cy });
    expect(calls.map((call) => [call.name, call.args[0]])).toEqual([["move", OTHER_ID], ["endCoalesce", undefined]]);
    expect(retried).toEqual([]);
  });

  test("the same pair with B moved aside: A's Try again is on top again", async () => {
    const a = overlayOf(STILL_ID, { scale: 0.2 });
    const b = overlayOf(OTHER_ID, { scale: 0.2, centerXPct: 80, centerYPct: 80 });
    filesByOverlay = { [STILL_ID]: { ...FILE, accessFailed: true }, [OTHER_ID]: { ...FILE, assetId: "b", assetKey: "still:2" } };
    const retried: string[] = [];
    await render({ overlays: [a, b], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    const fillA = q(`[data-media-overlay-retry="${STILL_ID}"]`)!;
    const centre = drawn(fillA);
    expect(surfaceAt({ x: centre.cx, y: centre.cy })).toBe(fillA as never);
    await click(fillA.querySelector("button"));
    expect(retried).toEqual(["a"]);
  });

  test("a still whose picture fails to load (not its URL) also gets the canvas's Try again", async () => {
    const retried: string[] = [];
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    expect(q(`[data-media-overlay-retry="${STILL_ID}"]`)).toBeNull();
    const picture = painted(STILL_ID)!.querySelector(`img[src="${FILE.url}"]`)!;
    await act(async () => {
      picture.dispatchEvent(new browser.Event("error") as never);
    });
    const fill = q(`[data-media-overlay-retry="${STILL_ID}"]`)!;
    expect(fill.textContent).toContain(MEDIA_OVERLAY_COPY.accessFailed);
    await click(fill.querySelector("button"));
    expect(retried).toEqual(["a"]);
  });

  test("read-only: Try again still retries (it changes no document)", async () => {
    file = { ...FILE, accessFailed: true };
    const retried: string[] = [];
    await render({ overlays: [overlayOf(STILL_ID)], writable: false, painter: "real", onRetryAccess: (id) => retried.push(id) });
    await click(q(`[data-media-overlay-retry="${STILL_ID}"]`)!.querySelector("button"));
    expect(retried).toEqual(["a"]);
    expect(calls).toEqual([]);
  });
});

// ─── Re-check 2 (findings 10 and 11) ─────────────────────────────────────────────────────────────

/** Elements whose own text is `text`: one per visible copy of a line. */
const copiesOf = (text: string) =>
  [...stage.querySelectorAll("*")].filter((element) => [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent === text));
/** The Emotion rule behind an element's Chakra class (happy-dom resolves no CSS variables, so computed colours are empty). */
const styleRuleOf = (element: Element) => {
  const className = element.className.split(" ").at(-1)!;
  return [...browser.document.styleSheets].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).filter((text) => text.startsWith(`.${className} `)).join("\n");
};
const recovery = (id: string) => q(`[data-media-overlay-retry="${id}"]`);

describe("finding 11: one recovery layout, drawn by the canvas", () => {
  test("the painter only dims a failed overlay; the canvas's recovery holds the note and Try again together, clipped to the same window", async () => {
    file = { ...FILE, accessFailed: true };
    const retried: string[] = [];
    // Cropped, rotated and small, so the window's clipping and turn matter.
    const overlay = overlayOf(STILL_ID, { scale: 0.12, rotationDeg: -20, crop: { x: 0.2, y: 0.1, width: 0.5, height: 0.6 } });
    await render({ overlays: [overlay], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    // The painter: a scrim over the thumbnail, no note text and no button.
    const wrapper = painted(STILL_ID)!;
    expect(wrapper.textContent).toBe("");
    expect(wrapper.querySelector("button")).toBeNull();
    const scrim = wrapper.lastElementChild as unknown as HTMLElement;
    expect(scrim.tagName).toBe("DIV");
    expect(scrim.children.length).toBe(0);
    expect(styleRuleOf(scrim)).toContain("background: var(--chakra-colors-studio-scrim)");
    // The canvas: one centred column holding the note, then the button: nothing has to line up with the painter.
    const fill = recovery(STILL_ID)!;
    const column = fill.firstElementChild as unknown as HTMLElement;
    expect(fill.children.length).toBe(1);
    expect([...column.children].map((child) => child.textContent)).toEqual([MEDIA_OVERLAY_COPY.accessFailed, MEDIA_OVERLAY_COPY.retry]);
    expect(column.children[1]!.tagName).toBe("BUTTON");
    const columnStyle = browser.getComputedStyle(column as never);
    expect([columnStyle.display, columnStyle.flexDirection, columnStyle.justifyContent]).toEqual(["flex", "column", "center"]);
    // No second scrim over the painter's.
    expect(styleRuleOf(column)).not.toContain("background");
    // The note is drawn once on the whole stage.
    expect(copiesOf(MEDIA_OVERLAY_COPY.accessFailed)).toHaveLength(1);
    expect(copiesOf(MEDIA_OVERLAY_COPY.retry)).toHaveLength(1);
    // Same window as the painter's (crop and rotation included), clipped the same way.
    expectSameBox(drawn(fill), drawn(wrapper), "recovery vs painted window");
    expect(wrapper.style.overflow).toBe("hidden");
    expect(browser.getComputedStyle(fill as never).overflow).toBe("hidden");
    // It still works and stays in this overlay's pointer order.
    expect(fill.previousElementSibling).toBe(hit(STILL_ID) as never);
    await click(column.children[1]!);
    expect(retried).toEqual(["a"]);
  });

  test("with no retry the canvas still draws the note (once), with no button", async () => {
    file = { ...FILE, accessFailed: true };
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, painter: "real" });
    expect(recovery(STILL_ID)?.textContent).toBe(MEDIA_OVERLAY_COPY.accessFailed);
    expect(recovery(STILL_ID)?.querySelector("button")).toBeNull();
    expect(painted(STILL_ID)?.textContent).toBe("");
    expect(copiesOf(MEDIA_OVERLAY_COPY.accessFailed)).toHaveLength(1);
  });
});

describe("finding 10: a still's failure clears when the retried file loads", () => {
  const failThenRetry = async (retried: string[]) => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, painter: "real", onRetryAccess: (id) => retried.push(id) });
    const first = painted(STILL_ID)!.querySelector(`img[src="${FILE.url}"]`)!;
    await act(async () => {
      first.dispatchEvent(new browser.Event("error") as never);
    });
    expect(recovery(STILL_ID)).not.toBeNull();
    await click(recovery(STILL_ID)!.querySelector("button"));
    expect(retried).toEqual(["a"]);
    return first;
  };
  const props = (retried: string[]) => ({ overlays: [overlayOf(STILL_ID)], writable: true, live: false, painter: "real" as const, onRetryAccess: (id: string) => void retried.push(id) });
  const expectRecovered = (url: string) => {
    const picture = painted(STILL_ID)!.querySelector(`img[src="${url}"]`) as unknown as HTMLElement;
    expect(picture.style.visibility).toBe("visible");
    expect(painted(STILL_ID)!.textContent).toBe("");
    expect(painted(STILL_ID)!.lastElementChild).toBe(picture as never);
    expect(recovery(STILL_ID)).toBeNull();
    expect(copiesOf(MEDIA_OVERLAY_COPY.accessFailed)).toHaveLength(0);
    expect(copiesOf(MEDIA_OVERLAY_COPY.retry)).toHaveLength(0);
  };

  test("error → Try again → URL withdrawn → the SAME URL again → load: no note, no Try again, not reported", async () => {
    const retried: string[] = [];
    const first = await failThenRetry(retried);
    // The resolver withdraws the URL while it signs again: the thumbnail, and nothing failed.
    file = { ...FILE, url: null };
    await render(props(retried));
    expect(recovery(STILL_ID)).toBeNull();
    expect(painted(STILL_ID)!.textContent).toBe("");
    // It signs to the very same URL: a new image, not yet failed.
    file = FILE;
    await render(props(retried));
    const again = painted(STILL_ID)!.querySelector(`img[src="${FILE.url}"]`)!;
    expect(again).not.toBe(first);
    expect(recovery(STILL_ID)).toBeNull();
    await act(async () => {
      again.dispatchEvent(new browser.Event("load") as never);
    });
    expectRecovered(FILE.url!);
    // And if that same URL fails again, the recovery comes back.
    await act(async () => {
      again.dispatchEvent(new browser.Event("error") as never);
    });
    expect(recovery(STILL_ID)?.textContent).toContain(MEDIA_OVERLAY_COPY.accessFailed);
  });

  test("error → Try again → a different URL → load: recovered", async () => {
    const retried: string[] = [];
    await failThenRetry(retried);
    const refreshed = "https://r2.example/still.png?signed=2";
    file = { ...FILE, url: refreshed };
    await render(props(retried));
    expect(recovery(STILL_ID)).toBeNull();
    await act(async () => {
      painted(STILL_ID)!.querySelector(`img[src="${refreshed}"]`)!.dispatchEvent(new browser.Event("load") as never);
    });
    expectRecovered(refreshed);
  });
});

describe("finding 3: Crop keeps its keys from the Studio's shortcuts", () => {
  test("split, undo and redo chords never reach the window; save still does; Tab and Enter keep their default", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    const bubbled: string[] = [];
    const captured: string[] = [];
    const shell = (event: KeyboardEvent) => void bubbled.push(event.key);
    const save = (event: KeyboardEvent) => void captured.push(event.key);
    browser.addEventListener("keydown", shell as never);
    browser.addEventListener("keydown", save as never, { capture: true });
    try {
      const chords: KeyboardEventInit[] = [
        { key: "b", ctrlKey: true },
        { key: "b", metaKey: true },
        { key: "z", ctrlKey: true },
        { key: "z", metaKey: true, shiftKey: true },
        { key: "y", ctrlKey: true },
        { key: "Delete" },
      ];
      const targets = [q("[data-media-overlay-crop-box]")!, buttonByText(MEDIA_OVERLAY_CROP_COPY.reset), q('[data-crop-handle="se"]')!];
      for (const target of targets) for (const chord of chords) await dispatchKey(target, chord);
      expect(bubbled).toEqual([]);
      expect(captured.length).toBe(targets.length * chords.length);
      // Global save listens in the capture phase and still sees Ctrl/Cmd+S.
      await dispatchKey(q("[data-media-overlay-crop-box]")!, { key: "s", ctrlKey: true });
      expect(captured.at(-1)).toBe("s");
      // Focus navigation and native activation are left alone.
      expect((await dispatchKey(q("[data-media-overlay-crop-box]")!, { key: "Tab" })).defaultPrevented).toBe(false);
      expect((await dispatchKey(buttonByText(MEDIA_OVERLAY_CROP_COPY.apply), { key: "Enter" })).defaultPrevented).toBe(false);
      expect((await dispatchKey(buttonByText(MEDIA_OVERLAY_CROP_COPY.reset), { key: " " })).defaultPrevented).toBe(false);
    } finally {
      browser.removeEventListener("keydown", shell as never);
      browser.removeEventListener("keydown", save as never, { capture: true });
    }
    expect(dialog()).not.toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("finding 4: a selection change mid-gesture leaves the new selection's frame alone", () => {
  test("drag A, select B: the frame shows B where B is; A's painting and hit area are put back", async () => {
    const a = overlayOf(STILL_ID, { centerXPct: 30, centerYPct: 40, rotationDeg: 30 });
    const b = overlayOf(OTHER_ID, { centerXPct: 75, centerYPct: 60, rotationDeg: -45 });
    await render({ overlays: [a, b], writable: true });
    await press(hit(STILL_ID), { clientX: 100, clientY: 250 });
    await moveTo({ clientX: 40, clientY: 200 });
    expect(painted(STILL_ID)?.style.transform).toMatch(/^translate\(/);
    await act(async () => {
      setSelected(OTHER_ID);
    });
    const restB = mediaOverlayPreviewBox(geometryOf(b), SCALE).wrapper;
    const restA = mediaOverlayPreviewBox(geometryOf(a), SCALE).wrapper;
    expect(frame()?.dataset.mediaOverlayFrame).toBe(OTHER_ID);
    const restOf = (box: typeof restB) => ({ cx: box.left + box.width / 2, cy: box.top + box.height / 2, width: box.width, height: box.height, rotationDeg: box.rotationDeg });
    expectSameBox(drawn(frame()), restOf(restB), "B's frame");
    expect(painted(STILL_ID)?.style.transform).toBe("rotate(30deg)");
    expectSameBox(drawn(hit(STILL_ID)), restOf(restA), "A's hit area");
    await release({ clientX: 40, clientY: 200 });
    expect(calls).toEqual([]);
  });
});

describe("finding 5: an open Crop follows the file's URL", () => {
  test("pending → ready → refreshed → failed (Try again) → ready, while the dialog stays open", async () => {
    mediaKind = "video";
    file = { ...FILE, url: null, thumbnailUrl: "https://r2.example/clip-thumb.webp" };
    const retried: string[] = [];
    const props = { overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID, onRetryAccess: (id: string) => void retried.push(id) };
    await render(props);
    await click(cropButton());
    const stageVideo = () => q<HTMLVideoElement>("[data-media-overlay-crop-stage] video");
    expect(stageVideo()).toBeNull();
    expect(q("[data-media-overlay-crop-stage] img")?.getAttribute("src")).toBe("https://r2.example/clip-thumb.webp");

    file = { ...file, url: "https://r2.example/clip.mp4" };
    await render(props);
    expect(stageVideo()?.getAttribute("src")).toBe("https://r2.example/clip.mp4");

    file = { ...file, url: "https://r2.example/clip.mp4?refreshed" };
    await render(props);
    expect(stageVideo()?.getAttribute("src")).toBe("https://r2.example/clip.mp4?refreshed");

    file = { ...file, url: null, accessFailed: true };
    await render(props);
    expect(stageVideo()).toBeNull();
    expect(q("[data-media-overlay-crop-recovery]")?.textContent).toContain(MEDIA_OVERLAY_COPY.accessFailed);
    await click(buttonByText(MEDIA_OVERLAY_COPY.retry));
    expect(retried).toEqual(["a"]);

    file = { ...file, url: "https://r2.example/clip.mp4?again", accessFailed: false };
    await render(props);
    expect(stageVideo()?.getAttribute("src")).toBe("https://r2.example/clip.mp4?again");
    expect(q("[data-media-overlay-crop-recovery]")).toBeNull();
    expect(dialog()).not.toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("finding 6: the crop resizes from the keyboard", () => {
  test("each handle is a labelled tab stop; arrows on it resize (Custom), and Apply saves the result", async () => {
    await render({ overlays: [overlayOf(STILL_ID, { crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.6 } })], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    const handles = [...browser.document.querySelectorAll("[data-crop-handle]")] as unknown as HTMLElement[];
    expect(handles.length).toBe(8);
    for (const handle of handles) {
      expect(handle.tabIndex).toBe(0);
      expect(handle.getAttribute("aria-hidden")).toBeNull();
      expect(handle.getAttribute("aria-label")).toBe(MEDIA_OVERLAY_CROP_COPY.handle[handle.dataset.cropHandle as keyof typeof MEDIA_OVERLAY_CROP_COPY.handle]);
    }
    const box = q("[data-media-overlay-crop-box]")!;
    const handle = (name: string) => q(`[data-crop-handle="${name}"]`)!;
    handle("e").focus();
    expect(browser.document.activeElement).toBe(handle("e") as never);
    for (let i = 0; i < 10; i++) await key(handle("e"), "ArrowLeft");
    // The right edge came in; the box did not move.
    expect(percentOf(box.style.left)).toBeCloseTo(0.1, 6);
    expect(percentOf(box.style.width)).toBeCloseTo(0.4, 6);
    for (let i = 0; i < 5; i++) await key(handle("s"), "ArrowUp");
    expect(percentOf(box.style.height)).toBeCloseTo(0.55, 6);
    for (let i = 0; i < 2; i++) await key(handle("nw"), "ArrowRight");
    expect(percentOf(box.style.left)).toBeCloseTo(0.12, 6);
    expect(percentOf(box.style.width)).toBeCloseTo(0.38, 6);
    expect(dialog()?.textContent).toContain("Custom");
    await click(buttonByText(MEDIA_OVERLAY_CROP_COPY.apply));
    expect(calls.length).toBe(1);
    const [, crop] = calls[0]!.args as [string, { x: number; y: number; width: number; height: number }];
    expect(crop.x).toBeCloseTo(0.12, 6);
    expect(crop.y).toBeCloseTo(0.1, 6);
    expect(crop.width).toBeCloseTo(0.38, 6);
    expect(crop.height).toBeCloseTo(0.55, 6);
  });

  test("with a ratio locked, a handle's arrows keep the ratio", async () => {
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID });
    await click(cropButton());
    // The whole picture opens on Original.
    const box = q("[data-media-overlay-crop-box]")!;
    for (let i = 0; i < 10; i++) await key(q('[data-crop-handle="e"]')!, "ArrowLeft");
    expect(percentOf(box.style.width)).toBeCloseTo(0.9, 6);
    expect(percentOf(box.style.height)).toBeCloseTo(0.9, 6);
    expect(percentOf(box.style.left)).toBeCloseTo(0, 6);
    expect(dialog()?.textContent).toContain("Original");
  });
});

describe("finding 8: Crop's Try again is never under the crop box", () => {
  test("the recovery bar sits outside the stage that clips the box; retry works and the box still moves and resizes", async () => {
    file = { ...FILE, accessFailed: true };
    const retried: string[] = [];
    await render({ overlays: [overlayOf(STILL_ID)], writable: true, initialSelected: STILL_ID, onRetryAccess: (id) => retried.push(id) });
    await click(cropButton());
    const stageEl = q("[data-media-overlay-crop-stage]")!;
    const box = q("[data-media-overlay-crop-box]")!;
    const recovery = q("[data-media-overlay-crop-recovery]")!;
    const retry = buttonByText(MEDIA_OVERLAY_COPY.retry);
    // The default crop is the whole picture: the box fills the stage.
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(["0%", "0%", "100%", "100%"]);
    // The box is positioned inside the stage, which is its containing block and clips it, so nothing of
    // the box (its dimming shadow included) reaches past the stage; the recovery bar is outside the stage.
    expect(stageEl.contains(box as never)).toBe(true);
    expect(browser.getComputedStyle(box as never).position).toBe("absolute");
    expect(browser.getComputedStyle(stageEl as never).position).toBe("relative");
    expect(browser.getComputedStyle(stageEl as never).overflow).toBe("hidden");
    expect(recovery.contains(retry as never)).toBe(true);
    expect(stageEl.contains(recovery as never)).toBe(false);
    expect(box.contains(recovery as never)).toBe(false);
    expect(stageEl.compareDocumentPosition(recovery as never) & 4).toBe(4);
    // The stage itself only dims the thumbnail.
    expect(stageEl.querySelector("button")).toBeNull();
    await click(retry);
    expect(retried).toEqual(["a"]);
    // The box still resizes from a handle and moves by its inside (a whole-picture box has no room to move, so resize first).
    stageEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 225, right: 400, bottom: 225, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const handle = q('[data-crop-handle="e"]')!;
    await act(async () => {
      handle.dispatchEvent(pointer("pointerdown", { clientX: 400, clientY: 112 }) as never);
      handle.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 112 }) as never);
      handle.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 112 }) as never);
    });
    expect(box.style.width).toBe("50%");
    await act(async () => {
      box.dispatchEvent(pointer("pointerdown", { clientX: 100, clientY: 112 }) as never);
      box.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 112 }) as never);
      box.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 112 }) as never);
    });
    expect(box.style.left).toBe("25%");
    await click(buttonByText(MEDIA_OVERLAY_CROP_COPY.apply));
    expect(calls.map((call) => call.name)).toEqual(["crop"]);
    expect(dialog()).toBeNull();
  });
});
