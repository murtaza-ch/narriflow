import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import type { Measure } from "@narriflow/caption-scene";
import type { CompositionActiveRange, CompositionMotionGraphicVisualLayer } from "@narriflow/composition-plan";
import { type StudioEdits, type StudioMotionGraphic, studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/studio" });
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

type Update = (edits: StudioEdits) => StudioEdits;
const identity = {
  compositeToBaseEdited: (t: number) => t,
  baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
};
const studio = {
  studioEdits: studioEditsSchema.parse({}),
  setStudioEdits: mock((_update: Update, _coalesceKey?: string) => {}),
  endCoalesce: mock(() => {}),
  selectedMotionGraphicId: null as string | null,
  selectMotionGraphic: mock((_id: string) => {}),
  removeMotionGraphic: mock((_id: string) => {}),
  seekTo: mock((_t: number) => {}),
  playhead: 1,
  playbackClock: { getSnapshot: () => studio.playhead, subscribe: () => () => {} },
  ...identity,
  editedTimeMap: { editedDurationSec: 60 },
  clipInfo: { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } },
  upgradePrompts: { motionGraphics: null },
  captionLayers: [],
  captionSceneCuts: [],
  // Advances on every read: a pending placement always finds the history moved on and leaves the graphic put.
  getHistoryRevision: (() => {
    let revision = 0;
    return () => ++revision;
  })(),
  aspectRatio: "9:16",
};
mock.module("./studio-shell", () => ({ useStudio: () => studio }));

// Canvas text measurement needs a real browser: measure with fixed metrics, and stand in for the painter
// (its own suite covers painting) with the number of pieces it was given.
const fakeMeasure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const painter = await import("./caption-scene-painter");
mock.module("./caption-scene-painter", () => ({
  ...painter,
  canvasMeasure: () => fakeMeasure,
  CaptionSceneLayers: ({ built }: { built: { scene: { pieces: readonly { id: string }[] } } }) => (
    <div data-scene-pieces={built.scene.pieces.length} data-scene-graphics={[...new Set(built.scene.pieces.map((piece) => piece.id.split(":")[1]))].join(",")} />
  ),
}));

const { createRoot } = await import("react-dom/client");
const { ChakraProvider } = await import("@chakra-ui/react");
const { system } = await import("@narriflow/ui/theme");
const { MotionGraphicCanvas, StudioMotionGraphics } = await import("./motion-graphic-layer");
const { createMotionGraphicProgramsLoader, motionGraphicPrograms } = await import("./motion-graphic-scene");
const realPrograms = await import("@narriflow/motion-graphics");

let root: Root | null = null;
const CANVAS = { width: 1080, height: 1920 };
const SCALE = 0.25;

beforeAll(async () => {
  await motionGraphicPrograms.load();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedMotionGraphicId = null;
  studio.playhead = 1;
  for (const fn of [studio.setStudioEdits, studio.endCoalesce, studio.selectMotionGraphic, studio.removeMotionGraphic, studio.seekTo]) fn.mockReset();
});
afterAll(() => browser.happyDOM.abort());

function seed(graphics: Array<Partial<StudioMotionGraphic> & { id: string; startSec: number; endSec: number }>) {
  studio.studioEdits = { ...studioEditsSchema.parse({}), motionGraphics: graphics.map((graphic) => studioMotionGraphicSchema.parse({ templateId: "big-number-classic", centerX: 50, centerY: 40, ...graphic })) };
}

/** The plan's layers for the seeded graphics (no inserted scenes: composition time is base time). */
function planLayers(): CompositionMotionGraphicVisualLayer[] {
  return studio.studioEdits.motionGraphics.map((graphic) => ({
    id: `motion-graphic:${graphic.id}`,
    kind: "motion_graphic",
    activeRange: { startSec: graphic.startSec, endSec: graphic.endSec },
    destination: { x: 0, y: 0, width: CANVAS.width, height: CANVAS.height },
    rotationDeg: 0,
    opacity: 1,
    zIndex: 35,
    value: graphic,
  }));
}

let insertedScenes: CompositionActiveRange[] = [];

function render() {
  root?.render(
    <ChakraProvider value={system}>
      <StudioMotionGraphics layers={planLayers()} insertedScenes={insertedScenes} canvas={CANVAS} scale={SCALE} currentTime={studio.playhead} boundsRef={{ current: null }} />
    </ChakraProvider>,
  );
}

async function mount() {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => render());
  return container;
}

async function rerender() {
  await act(async () => render());
}

const hit = (container: Element, id: string) => container.querySelector(`[data-motion-graphic-hit="${id}"]`) as unknown as HTMLElement | null;
const frame = (container: Element) => container.querySelector("[data-motion-graphic-frame]") as unknown as HTMLElement | null;
const toolbar = () => browser.document.querySelector('[role="toolbar"][aria-label="Motion graphic"]') as unknown as HTMLElement | null;

function pointer(type: string, init: { clientX: number; clientY: number; pointerId?: number }) {
  const { pointerId = 1, ...rest } = init;
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1, ...rest });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

/** Replays every write in order, as the Studio store would. */
function edited(): StudioEdits {
  return studio.setStudioEdits.mock.calls.reduce((edits, [update]) => update(edits), studio.studioEdits);
}

const px = (value: string) => Number.parseFloat(value);

test("paints the planned graphics and gives the ones on screen a hit area from their box", async () => {
  seed([
    { id: "a", startSec: 0, endSec: 4 },
    { id: "b", templateId: "reply-to-comment-classic", startSec: 3, endSec: 8, centerY: 70 },
  ]);
  studio.playhead = 1;
  const container = await mount();
  const scene = container.querySelector("[data-scene-pieces]") as unknown as HTMLElement;
  expect(Number(scene.dataset.scenePieces)).toBeGreaterThan(0);
  // Both graphics are in the one scene (the painter shows each at its time); only `a` is on screen at 1 s.
  expect(scene.dataset.sceneGraphics).toBe("a,b");
  expect(hit(container, "a")).not.toBeNull();
  expect(hit(container, "b")).toBeNull();
  const box = hit(container, "a")!;
  // The box is around the centre (50 %, 40 % of a 270 × 480 preview).
  expect(px(box.style.left)).toBeLessThan(135);
  expect(px(box.style.left) + px(box.style.width)).toBeGreaterThan(135);
  expect(px(box.style.top)).toBeLessThan(192);
  expect(px(box.style.top) + px(box.style.height)).toBeGreaterThan(192);
  expect(box.getAttribute("aria-label")).toBe("Select Big number");

  studio.playhead = 3.5;
  await rerender();
  expect(hit(container, "a")).not.toBeNull();
  expect(hit(container, "b")).not.toBeNull();
});

test("nothing takes the pointer inside an inserted scene", async () => {
  seed([{ id: "a", startSec: 0, endSec: 6 }]);
  insertedScenes = [{ startSec: 2, endSec: 3 }];
  try {
    studio.playhead = 2.5;
    const container = await mount();
    expect(hit(container, "a")).toBeNull();
    studio.playhead = 3;
    await rerender();
    expect(hit(container, "a")).not.toBeNull();
  } finally {
    insertedScenes = [];
  }
});

test("a press selects without writing; the selection shows a frame with four grips and the toolbar", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4 }, { id: "b", startSec: 0, endSec: 4, centerY: 75 }]);
  const container = await mount();
  expect(frame(container)).toBeNull();
  await act(async () => {
    hit(container, "a")!.dispatchEvent(pointer("pointerdown", { clientX: 135, clientY: 192 }));
    browser.dispatchEvent(pointer("pointerup", { clientX: 135, clientY: 192 }));
  });
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith("a");
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
  expect(studio.seekTo).not.toHaveBeenCalled();

  studio.selectedMotionGraphicId = "a";
  await rerender();
  expect(frame(container)?.dataset.motionGraphicFrame).toBe("a");
  expect(container.querySelectorAll("[data-motion-graphic-grip]")).toHaveLength(4);
  expect(hit(container, "a")!.getAttribute("aria-pressed")).toBe("true");
  expect(toolbar()?.textContent).toContain("Duplicate");
  expect(toolbar()?.textContent).toContain("Delete");

  // Selecting the other graphic moves the frame; clearing the selection removes it.
  studio.selectedMotionGraphicId = "b";
  await rerender();
  expect(frame(container)?.dataset.motionGraphicFrame).toBe("b");
  studio.selectedMotionGraphicId = null;
  await rerender();
  expect(frame(container)).toBeNull();
  expect(toolbar()).toBeNull();
});

test("Enter on a focused graphic selects it without reaching the Studio's shortcuts", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4 }]);
  const container = await mount();
  const onWindow = mock(() => {});
  browser.addEventListener("keydown", onWindow);
  await act(async () => {
    hit(container, "a")!.dispatchEvent(new browser.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  });
  browser.removeEventListener("keydown", onWindow);
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith("a");
  expect(onWindow).not.toHaveBeenCalled();
});

test("dragging moves the centre as one write and one undo step, drawn live from a draft", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }]);
  studio.selectedMotionGraphicId = "a";
  const container = await mount();
  const before = px(hit(container, "a")!.style.left);
  await act(async () => {
    hit(container, "a")!.dispatchEvent(pointer("pointerdown", { clientX: 54, clientY: 96 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 64, clientY: 96 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 81, clientY: 120 }));
  });
  // Mid-gesture: drawn where the pointer is, nothing written, the toolbar hidden.
  expect(px(hit(container, "a")!.style.left)).toBeCloseTo(before + 27, 0);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(toolbar()).toBeNull();
  await act(async () => {
    browser.dispatchEvent(pointer("pointerup", { clientX: 81, clientY: 120 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBe("motion-graphic-canvas-move-a");
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  // 27 px of a 270 px preview = 10 %; 24 px of 480 px = 5 %.
  expect(edited().motionGraphics[0]).toMatchObject({ centerX: 30, centerY: 25 });
});

test("a cancelled drag writes nothing", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }]);
  const container = await mount();
  await act(async () => {
    hit(container, "a")!.dispatchEvent(pointer("pointerdown", { clientX: 54, clientY: 96 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 90, clientY: 96 }));
    browser.dispatchEvent(pointer("pointercancel", { clientX: 90, clientY: 96 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
});

test("a corner grip scales about the centre as one write", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4 }]);
  studio.selectedMotionGraphicId = "a";
  const container = await mount();
  const grip = container.querySelector('[data-motion-graphic-grip="se"]') as unknown as HTMLElement;
  // The centre is at (135, 192) on screen: twice as far from it doubles the scale.
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 175, clientY: 222 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 215, clientY: 252 }));
    browser.dispatchEvent(pointer("pointerup", { clientX: 215, clientY: 252 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBe("motion-graphic-canvas-corner-a");
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  expect(edited().motionGraphics[0]).toMatchObject({ scale: 2, centerX: 50, centerY: 40 });
});

test("the toolbar duplicates and deletes the selected graphic", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4 }]);
  studio.selectedMotionGraphicId = "a";
  await mount();
  const button = (label: string) => [...toolbar()!.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes(label)) as unknown as HTMLElement;
  await act(async () => button("Duplicate").click());
  await until(() => edited().motionGraphics.length === 2);
  const copies = edited().motionGraphics;
  expect(copies).toHaveLength(2);
  expect(copies[1]).toMatchObject({ templateId: "big-number-classic", startSec: 4, endSec: 8 });
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith(copies[1]!.id);
  await act(async () => button("Delete").click());
  expect(studio.removeMotionGraphic).toHaveBeenCalledWith("a");
});

// ─── Review fixes (review-05.md) ─────────────────────────────────────────────

/** Starts a drag of `id` from (54, 96) and moves it by (27, 24) preview px; returns the hit area. */
async function dragHalfway(container: Element, id: string) {
  const area = hit(container, id)!;
  await act(async () => {
    area.dispatchEvent(pointer("pointerdown", { clientX: 54, clientY: 96 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 81, clientY: 120 }));
  });
  return area;
}

test("a lost pointer capture drops the drag: nothing is written and later moves do nothing", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }]);
  const container = await mount();
  const before = hit(container, "a")!.style.left;
  const area = await dragHalfway(container, "a");
  expect(hit(container, "a")!.style.left).not.toBe(before);
  await act(async () => {
    area.dispatchEvent(pointer("lostpointercapture", { clientX: 81, clientY: 120 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 200, clientY: 200 }));
    browser.dispatchEvent(pointer("pointerup", { clientX: 200, clientY: 200 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
  expect(hit(container, "a")!.style.left).toBe(before);
  // The next drag is a gesture of its own: one write, one undo step.
  await dragHalfway(container, "a");
  await act(async () => browser.dispatchEvent(pointer("pointerup", { clientX: 81, clientY: 120 })));
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
});

test("window blur drops the drag", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }]);
  const container = await mount();
  await dragHalfway(container, "a");
  await act(async () => {
    browser.dispatchEvent(new browser.Event("blur"));
    browser.dispatchEvent(pointer("pointerup", { clientX: 81, clientY: 120 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("unmounting mid-drag drops the drag: a later release writes nothing", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }]);
  const container = await mount();
  await dragHalfway(container, "a");
  await act(async () => root?.unmount());
  root = null;
  await act(async () => {
    browser.dispatchEvent(pointer("pointermove", { clientX: 120, clientY: 150 }));
    browser.dispatchEvent(pointer("pointerup", { clientX: 120, clientY: 150 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
});

test("another selection mid-drag drops the drag", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }, { id: "b", startSec: 0, endSec: 4, centerY: 75 }]);
  studio.selectedMotionGraphicId = "a";
  const container = await mount();
  await dragHalfway(container, "a");
  studio.selectedMotionGraphicId = "b";
  await rerender();
  await act(async () => browser.dispatchEvent(pointer("pointerup", { clientX: 81, clientY: 120 })));
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("a second pointer neither takes over, moves nor ends the drag", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4, centerX: 20, centerY: 20 }, { id: "b", startSec: 0, endSec: 4, centerY: 75 }]);
  const container = await mount();
  await dragHalfway(container, "a");
  await act(async () => {
    hit(container, "b")!.dispatchEvent(pointer("pointerdown", { clientX: 135, clientY: 360, pointerId: 2 }));
    browser.dispatchEvent(pointer("pointermove", { clientX: 250, clientY: 400, pointerId: 2 }));
    browser.dispatchEvent(pointer("pointerup", { clientX: 250, clientY: 400, pointerId: 2 }));
  });
  expect(studio.selectMotionGraphic.mock.calls.map(([id]) => id)).toEqual(["a"]);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  await act(async () => browser.dispatchEvent(pointer("pointerup", { clientX: 81, clientY: 120 })));
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  expect(edited().motionGraphics[0]).toMatchObject({ centerX: 30, centerY: 25 });
  expect(edited().motionGraphics[1]).toMatchObject({ centerX: 50, centerY: 75 });
});

/** The canvas on its own, with a loader whose first `failures` downloads fail. */
async function mountWithFlakyLoader(failures: number) {
  let attempts = 0;
  const loader = createMotionGraphicProgramsLoader(async () => {
    attempts += 1;
    if (attempts <= failures) throw new Error("network down");
    return realPrograms;
  });
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  const draw = (entries: ReturnType<typeof planLayers>) =>
    root?.render(
      <ChakraProvider value={system}>
        <MotionGraphicCanvas
          entries={entries.map((layer) => ({ key: layer.id, graphic: layer.value, window: { fromMs: layer.activeRange.startSec * 1000, toMs: layer.activeRange.endSec * 1000 } }))}
          insertedWindows={[]}
          canvas={CANVAS}
          scale={SCALE}
          timeSource={studio.playbackClock}
          timeSec={1}
          selectedId={null}
          onSelect={() => {}}
          onCommit={() => {}}
          loader={loader}
        />
      </ChakraProvider>,
    );
  await act(async () => draw(planLayers()));
  return { container, draw, attempts: () => attempts };
}

const status = (container: Element) => container.querySelector("[data-motion-graphic-status]") as unknown as HTMLElement | null;
const settle = () => act(async () => new Promise((resolve) => browser.setTimeout(resolve, 0)));

test("a failed download says so with Try again, and Try again loads and draws the graphics", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    seed([{ id: "a", startSec: 0, endSec: 4 }]);
    const { container, attempts } = await mountWithFlakyLoader(1);
    await settle();
    expect(status(container)?.dataset.motionGraphicStatus).toBe("failed");
    expect(status(container)?.getAttribute("role")).toBe("alert");
    expect(status(container)?.textContent).toContain("Couldn't load the motion graphics preview");
    expect(hit(container, "a")).toBeNull();
    // Nothing retries on its own while the graphics stay the same.
    await settle();
    expect(attempts()).toBe(1);
    const retry = [...status(container)!.querySelectorAll("button")].find((button) => button.textContent === "Try again") as unknown as HTMLElement;
    await act(async () => retry.click());
    await settle();
    expect(attempts()).toBe(2);
    expect(status(container)).toBeNull();
    expect(hit(container, "a")).not.toBeNull();
  } finally {
    console.warn = warn;
  }
});

test("after a failed download the next change to the graphics tries again", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    seed([{ id: "a", startSec: 0, endSec: 4 }]);
    const { container, draw, attempts } = await mountWithFlakyLoader(1);
    await settle();
    expect(status(container)?.dataset.motionGraphicStatus).toBe("failed");
    seed([{ id: "a", startSec: 0, endSec: 4, centerX: 60 }]);
    await act(async () => draw(planLayers()));
    await settle();
    expect(attempts()).toBe(2);
    expect(hit(container, "a")).not.toBeNull();
  } finally {
    console.warn = warn;
  }
});

test("while the download runs, the canvas says it is loading", async () => {
  seed([{ id: "a", startSec: 0, endSec: 4 }]);
  const loader = createMotionGraphicProgramsLoader(() => new Promise(() => {}));
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () =>
    root?.render(
      <ChakraProvider value={system}>
        <MotionGraphicCanvas entries={[{ key: "k", graphic: studio.studioEdits.motionGraphics[0]!, window: { fromMs: 0, toMs: 4000 } }]} insertedWindows={[]} canvas={CANVAS} scale={SCALE} timeSource={studio.playbackClock} timeSec={1} selectedId={null} onSelect={() => {}} onCommit={() => {}} loader={loader} />
      </ChakraProvider>,
    ),
  );
  expect(status(container)?.dataset.motionGraphicStatus).toBe("loading");
  expect(status(container)?.getAttribute("role")).toBe("status");
});

/** Acts until `done()` holds (an insert awaits the programs before it writes), at most about 3 s. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 150 && !done(); tries++) await act(async () => { await Bun.sleep(20); });
}
