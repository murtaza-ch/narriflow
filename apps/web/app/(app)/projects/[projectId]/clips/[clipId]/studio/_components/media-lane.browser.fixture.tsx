import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { type StudioEdits, type StudioMediaOverlay, studioEditsSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/studio" });
const PX_PER_SEC = 10;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FINGERPRINT = "a".repeat(64);
const IMAGE_ID = uuid(901);
const GIF_ID = uuid(902);
const VIDEO_ID = uuid(903);
const GONE_ID = uuid(904);

const file = (id: string, title: string, kind: "image" | "video", contentType: string, durationSec: number | null, extra: Record<string, unknown> = {}) => ({
  id, title, kind, contentType, durationSec, fingerprint: FINGERPRINT, accessUrl: null, thumbnailUrl: null,
  width: 1920, height: 1080, missing: false, insertable: true, provenance: "uploaded" as const, ...extra,
});

const studio = {
  studioEdits: studioEditsSchema.parse({}),
  sceneBlocks: [] as Array<{ id: string; anchorSec: number; durationSec: number }>,
  setStudioEdits: mock((_next: StudioEdits, _coalesceKey?: string) => ({ accepted: true })),
  endCoalesce: mock(() => {}),
  selectedMediaOverlayId: null as string | null,
  selectMediaOverlay: mock((_id: string | null) => {}),
  documentWritable: true,
  getEditorDocument: () => ({ studioEdits: studio.studioEdits, sceneBlocks: studio.sceneBlocks }),
  registerVisualAsset: mock(() => {}),
  retryMediaAccess: mock(() => {}),
  seekTo: mock((_t: number) => {}),
  playhead: 0,
  playbackClock: { getSnapshot: () => studio.playhead, subscribe: () => () => {} },
  timelineSnapping: false,
  isInsertedSceneTime: (_t: number) => false,
  editedTimeMap: { editedDurationSec: 60 },
  visualAssets: [
    file(IMAGE_ID, "Logo on white background, final version.png", "image", "image/png", null, { thumbnailUrl: "https://example.test/logo.webp" }),
    file(GIF_ID, "party.gif", "image", "image/gif", 1.2, { animated: true }),
    file(VIDEO_ID, "b-roll.mp4", "video", "video/mp4", 10),
    file(GONE_ID, "deleted.png", "image", "image/png", null, { missing: true }),
  ],
};
mock.module("./studio-shell", () => ({ useStudio: () => studio }));

let MediaLane: typeof import("./media-lane").MediaLane;
let mediaLaneHeight: typeof import("./media-lane").mediaLaneHeight;
let mediaOverlayRows: typeof import("./media-lane-model").mediaOverlayRows;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
    Event: browser.Event, MouseEvent: browser.MouseEvent, KeyboardEvent: browser.KeyboardEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, CSS: browser.CSS,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ MediaLane, mediaLaneHeight } = await import("./media-lane"));
  ({ mediaOverlayRows } = await import("./media-lane-model"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.sceneBlocks = [];
  studio.selectedMediaOverlayId = null;
  studio.documentWritable = true;
  studio.timelineSnapping = false;
  studio.playhead = 0;
  for (const fn of [studio.setStudioEdits, studio.endCoalesce, studio.selectMediaOverlay, studio.seekTo]) fn.mockClear();
});
afterAll(() => browser.happyDOM.abort());

const overlay = (n: number, assetId: string, startSec: number, endSec: number, sourceStartSec = 0): StudioMediaOverlay => ({
  id: uuid(n),
  asset: { kind: "visual_asset", id: assetId, fingerprint: FINGERPRINT },
  startSec, endSec, sourceStartSec,
  centerXPct: 50, centerYPct: 50, scale: 1, rotationDeg: 0,
  crop: { x: 0, y: 0, width: 1, height: 1 },
});

function seed(...overlays: StudioMediaOverlay[]) {
  studio.studioEdits = studioEditsSchema.parse({ mediaOverlays: overlays });
}

let renders = 0;
/** Renders the lane from the Studio as it stands now (the timeline re-renders it after every store change). */
function renderLane() {
  renders += 1;
  const { rows, count } = mediaOverlayRows(studio.studioEdits.mediaOverlays, 60);
  root?.render(
    <ChakraProvider value={system}>
      <MediaLane left={40} top={120} width={600} height={mediaLaneHeight(count)} rows={rows} pxPerSec={PX_PER_SEC} guideTop={-96} guideHeight={240} />
    </ChakraProvider>,
  );
}

async function mount() {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => renderLane());
  return container;
}

const block = (container: Element, n: number) => container.querySelector(`[data-media-block="${uuid(n)}"]`) as unknown as HTMLElement;
const grip = (container: Element, n: number, side: "left" | "right") => block(container, n).querySelector(`[data-grip="${side}"]`) as unknown as HTMLElement;

function pointer(type: string, init: { clientX: number; button?: number; buttons?: number; pointerId?: number }) {
  const { pointerId = 1, ...rest } = init;
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...rest });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}
const key = (name: string) => new browser.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
const written = () => studio.setStudioEdits.mock.calls.map(([next]) => next);
const lastOverlay = (n: number) => written().at(-1)?.mediaOverlays.find((candidate) => candidate.id === uuid(n));

test("blocks show a thumbnail or kind icon, the name, a GIF mark, and pack overlapping overlays into rows", async () => {
  seed(overlay(1, IMAGE_ID, 0, 8), overlay(2, GIF_ID, 4, 12), overlay(3, VIDEO_ID, 9, 15));
  const container = await mount();
  expect(block(container, 1).textContent).toContain("Logo on white background");
  expect(block(container, 1).querySelector("[data-media-thumb]")?.getAttribute("src")).toBe("https://example.test/logo.webp");
  expect(block(container, 2).querySelector("[data-gif-mark]")?.textContent).toBe("GIF");
  expect(block(container, 1).querySelector("[data-gif-mark]")).toBeNull();
  expect(block(container, 3).querySelector("[data-media-thumb]")).toBeNull();
  expect(block(container, 3).querySelector("svg")).not.toBeNull();
  expect([block(container, 1).dataset.row, block(container, 2).dataset.row, block(container, 3).dataset.row]).toEqual(["0", "1", "0"]);
  expect(block(container, 2).style.left).toBe("40px");
  expect(block(container, 2).style.width).toBe("80px");
  expect(block(container, 1).getAttribute("aria-label")).toBe("Logo on white background, final version.png, 0:00.0 to 0:08.0");
});

test("a click selects and seeks into the overlay when the playhead is outside; Enter selects too", async () => {
  seed(overlay(1, IMAGE_ID, 10, 15));
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 141, buttons: 0 }));
  });
  expect(studio.selectMediaOverlay).toHaveBeenLastCalledWith(uuid(1));
  expect(studio.seekTo).toHaveBeenCalledWith(10);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  studio.selectMediaOverlay.mockClear();
  studio.playhead = 12;
  studio.seekTo.mockClear();
  await act(async () => {
    block(container, 1).dispatchEvent(key("Enter"));
  });
  expect(studio.selectMediaOverlay).toHaveBeenCalledWith(uuid(1));
  expect(studio.seekTo).not.toHaveBeenCalled();
});

test("the selected block uses the accent role and shows its grips", async () => {
  seed(overlay(1, IMAGE_ID, 0, 8), overlay(2, IMAGE_ID, 10, 18));
  studio.selectedMediaOverlayId = uuid(1);
  const container = await mount();
  expect(block(container, 1).getAttribute("aria-pressed")).toBe("true");
  expect(block(container, 2).getAttribute("aria-pressed")).toBe("false");
  expect(grip(container, 1, "left")).not.toBeNull();
});

test("a move paints the block during the drag and writes once on release, as one step", async () => {
  seed(overlay(1, GIF_ID, 10, 15, 0.4));
  const container = await mount();
  const before = renders;
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 190 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 240 }));
  });
  // Painted, not written: the store is untouched while the pointer is down.
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(block(container, 1).style.left).toBe("200px");
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 240, buttons: 0 }));
  });
  expect(renders).toBe(before);
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  // No coalesce key: the one write is one undo step.
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBeUndefined();
  expect(lastOverlay(1)).toMatchObject({ startSec: 20, endSec: 25, sourceStartSec: 0.4 });
});

test("the end grip stops at 0.5 s and a video's end stops at its source; nothing jumps on release", async () => {
  seed(overlay(1, IMAGE_ID, 10, 15), overlay(2, VIDEO_ID, 30, 34, 3));
  studio.selectedMediaOverlayId = uuid(1);
  const container = await mount();
  await act(async () => {
    grip(container, 1, "right").dispatchEvent(pointer("pointerdown", { clientX: 190 }));
    grip(container, 1, "right").dispatchEvent(pointer("pointermove", { clientX: 20 }));
  });
  expect(block(container, 1).style.width).toBe("5px");
  await act(async () => {
    grip(container, 1, "right").dispatchEvent(pointer("pointerup", { clientX: 20, buttons: 0 }));
  });
  expect(lastOverlay(1)).toMatchObject({ startSec: 10, endSec: 10.5 });

  studio.selectedMediaOverlayId = uuid(2);
  await act(async () => renderLane());
  await act(async () => {
    grip(container, 2, "right").dispatchEvent(pointer("pointerdown", { clientX: 380 }));
    grip(container, 2, "right").dispatchEvent(pointer("pointermove", { clientX: 600 }));
    grip(container, 2, "right").dispatchEvent(pointer("pointerup", { clientX: 600, buttons: 0 }));
  });
  // 10 s of source from media time 3: 7 s.
  expect(lastOverlay(2)).toMatchObject({ startSec: 30, endSec: 37, sourceStartSec: 3 });
});

test("a video's start grip moves its in-point and stops at the first frame", async () => {
  seed(overlay(1, VIDEO_ID, 10, 15, 2));
  studio.selectedMediaOverlayId = uuid(1);
  const container = await mount();
  await act(async () => {
    grip(container, 1, "left").dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    grip(container, 1, "left").dispatchEvent(pointer("pointermove", { clientX: 10 }));
    grip(container, 1, "left").dispatchEvent(pointer("pointerup", { clientX: 10, buttons: 0 }));
  });
  expect(lastOverlay(1)).toMatchObject({ startSec: 8, endSec: 15, sourceStartSec: 0 });
});

test("moves snap to the playhead when Snap is on", async () => {
  seed(overlay(1, IMAGE_ID, 10, 15));
  studio.timelineSnapping = true;
  studio.playhead = 22;
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 257 }));
  });
  const guide = container.querySelector("[data-media-guide]") as unknown as HTMLElement;
  expect(guide.style.display).toBe("block");
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 257, buttons: 0 }));
  });
  expect(lastOverlay(1)).toMatchObject({ startSec: 22, endSec: 27 });
  expect(guide.style.display).toBe("none");
});

test("a drag into a fifth overlay at one instant stops at the last allowed place, with the danger tone", async () => {
  seed(overlay(1, IMAGE_ID, 0, 4), overlay(2, IMAGE_ID, 20, 30), overlay(3, IMAGE_ID, 20, 30), overlay(4, IMAGE_ID, 20, 30), overlay(5, IMAGE_ID, 20, 30));
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 10 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 210 }));
  });
  expect(block(container, 1).dataset.stopped).toBe("");
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 210, buttons: 0 }));
  });
  expect(block(container, 1).dataset.stopped).toBeUndefined();
  const moved = lastOverlay(1)!;
  expect(moved.endSec).toBeCloseTo(20, 4);
  expect(moved.endSec).toBeLessThanOrEqual(20);
});

test("a move past one crowd stops before the next and commits what was painted, in both directions", async () => {
  const crowds = [
    overlay(2, IMAGE_ID, 10, 14), overlay(3, IMAGE_ID, 10, 14), overlay(4, IMAGE_ID, 10, 14), overlay(5, IMAGE_ID, 10, 14),
    overlay(6, IMAGE_ID, 20, 24), overlay(7, IMAGE_ID, 20, 24), overlay(8, IMAGE_ID, 20, 24), overlay(9, IMAGE_ID, 20, 24),
  ];
  seed(overlay(1, IMAGE_ID, 2, 4), ...crowds);
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 20 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 160 }));
  });
  // Between the crowds: free.
  expect(block(container, 1).style.left).toBe("160px");
  expect(block(container, 1).dataset.stopped).toBeUndefined();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 210 }));
  });
  // Toward 21 s: held at 18–20 s before the second crowd, not back at 8–10 s.
  expect(block(container, 1).dataset.stopped).toBe("");
  const painted = Number.parseFloat(block(container, 1).style.left);
  expect(painted).toBeCloseTo(180, 3);
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 210, buttons: 0 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastOverlay(1)!.startSec * PX_PER_SEC).toBeCloseTo(painted, 6);
  expect(lastOverlay(1)!.endSec).toBeLessThanOrEqual(20);

  // The reverse: from 26–28 s left past the second crowd, then toward 13 s holds at 14–16 s.
  studio.setStudioEdits.mockClear();
  seed(overlay(1, IMAGE_ID, 26, 28), ...crowds);
  await act(async () => renderLane());
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 260 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 160 }));
  });
  expect(block(container, 1).style.left).toBe("160px");
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 130 }));
  });
  expect(block(container, 1).dataset.stopped).toBe("");
  const reversed = Number.parseFloat(block(container, 1).style.left);
  expect(reversed).toBeCloseTo(140, 3);
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 130, buttons: 0 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastOverlay(1)!.startSec * PX_PER_SEC).toBeCloseTo(reversed, 6);
  expect(lastOverlay(1)!.startSec).toBeGreaterThanOrEqual(14);
});

test("a release missed outside the window commits; a cancelled pointer puts the block back", async () => {
  seed(overlay(1, IMAGE_ID, 10, 15));
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 190 }));
    // The next move arrives with no button down: the release happened outside.
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 300, buttons: 0 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastOverlay(1)).toMatchObject({ startSec: 15, endSec: 20 });

  studio.setStudioEdits.mockClear();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 240 }));
    block(container, 1).dispatchEvent(pointer("pointercancel", { clientX: 240, buttons: 0 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(block(container, 1).style.left).toBe("100px");
  // A later move of the dead pointer does nothing.
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 400 }));
  });
  expect(block(container, 1).style.left).toBe("100px");
});

test("Delete on the selected block removes it; a missing file shows a block that selects and deletes", async () => {
  seed(overlay(1, IMAGE_ID, 0, 4), overlay(2, GONE_ID, 4, 10), overlay(3, uuid(999), 10, 12));
  const container = await mount();
  expect(block(container, 2).textContent).toContain("Missing file");
  expect(block(container, 3).getAttribute("aria-label")).toBe("Missing file, 0:10.0 to 0:12.0");
  await act(async () => {
    block(container, 2).dispatchEvent(pointer("pointerdown", { clientX: 50 }));
    block(container, 2).dispatchEvent(pointer("pointerup", { clientX: 50, buttons: 0 }));
  });
  expect(studio.selectMediaOverlay).toHaveBeenLastCalledWith(uuid(2));
  studio.selectedMediaOverlayId = uuid(2);
  await act(async () => renderLane());
  const press = key("Delete");
  await act(async () => {
    block(container, 2).dispatchEvent(press);
  });
  expect(press.defaultPrevented).toBe(true);
  expect(written().at(-1)?.mediaOverlays.map((o) => o.id)).toEqual([uuid(1), uuid(3)]);
  // Backspace on a block that is not selected leaves it to the Studio.
  studio.setStudioEdits.mockClear();
  await act(async () => {
    block(container, 1).dispatchEvent(key("Backspace"));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("a read-only Studio shows blocks and selects them, but allows no gesture", async () => {
  seed(overlay(1, IMAGE_ID, 10, 15));
  studio.documentWritable = false;
  studio.selectedMediaOverlayId = uuid(1);
  const container = await mount();
  expect(block(container, 1)).not.toBeNull();
  expect(grip(container, 1, "left")).toBeNull();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointermove", { clientX: 240 }));
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 240, buttons: 0 }));
    block(container, 1).dispatchEvent(key("Delete"));
  });
  expect(studio.selectMediaOverlay).toHaveBeenCalledWith(uuid(1));
  expect(block(container, 1).style.left).toBe("100px");
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("an inserted Scene Block inside the span: the block is drawn across it", async () => {
  // A 3 s scene at composite 12: base 10–15 shows 10–12 and 15–18.
  studio.sceneBlocks = [{ id: "s", anchorSec: 12, durationSec: 3 }];
  seed(overlay(1, IMAGE_ID, 10, 15));
  const container = await mount();
  expect(block(container, 1).style.left).toBe("100px");
  expect(block(container, 1).style.width).toBe("80px");
});

test("twenty overlapping overlays pack into rows without overlapping blocks", async () => {
  // Each overlaps the next three: twenty in a chain, never more than four at once.
  const overlays = Array.from({ length: 20 }, (_, i) => overlay(i + 1, IMAGE_ID, i * 2, i * 2 + 7.5));
  seed(...overlays);
  const container = await mount();
  for (const a of overlays) {
    for (const b of overlays) {
      if (a.id === b.id || !(a.startSec < b.endSec && b.startSec < a.endSec)) continue;
      expect(block(container, Number(a.id.slice(-12))).dataset.row).not.toBe(block(container, Number(b.id.slice(-12))).dataset.row);
    }
  }
  const rows = new Set(overlays.map((_, i) => block(container, i + 1).dataset.row));
  expect(rows.size).toBe(4);
  expect(mediaLaneHeight(4)).toBe(4 * 26 + 3 * 3);
});

test("selecting while the playhead sits in an inserted scene inside the overlay seeks to its first visible moment", async () => {
  // A 3 s scene at composite 12: base 10–15 shows on 10–12 and 15–18; 12–15 is the scene, overlay hidden.
  studio.sceneBlocks = [{ id: "s", anchorSec: 12, durationSec: 3 }];
  seed(overlay(1, IMAGE_ID, 10, 15));
  studio.playhead = 13;
  const container = await mount();
  await act(async () => {
    block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 140, buttons: 0 }));
  });
  expect(studio.selectMediaOverlay).toHaveBeenLastCalledWith(uuid(1));
  expect(studio.seekTo).toHaveBeenCalledTimes(1);
  expect(studio.seekTo).toHaveBeenLastCalledWith(10);

  studio.seekTo.mockClear();
  await act(async () => {
    block(container, 1).dispatchEvent(key("Enter"));
  });
  expect(studio.seekTo).toHaveBeenCalledTimes(1);
  expect(studio.seekTo).toHaveBeenLastCalledWith(10);

  // On a visible slice (after the scene, or before it) the playhead stays.
  for (const playhead of [16, 11]) {
    studio.playhead = playhead;
    studio.seekTo.mockClear();
    await act(async () => {
      block(container, 1).dispatchEvent(pointer("pointerdown", { clientX: 140 }));
      block(container, 1).dispatchEvent(pointer("pointerup", { clientX: 140, buttons: 0 }));
      block(container, 1).dispatchEvent(key("Enter"));
    });
    expect(studio.seekTo).not.toHaveBeenCalled();
  }
});
