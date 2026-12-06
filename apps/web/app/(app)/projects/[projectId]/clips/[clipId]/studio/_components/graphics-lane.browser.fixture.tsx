import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { captionPresetSchema, type EditorDocument, editorDocumentSchema, studioEditsSchema, studioMotionGraphicSchema, type StudioEdits } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/studio" });
const PX_PER_SEC = 10;
const identity = {
  baseEditedToComposite: (t: number) => t,
  compositeToBaseEdited: (t: number) => t,
  baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
  isInsertedSceneTime: (_t: number) => false,
};
type Update = (edits: StudioEdits) => StudioEdits;

const studio = {
  studioEdits: studioEditsSchema.parse({}),
  setStudioEdits: mock((_update: Update, _coalesceKey?: string) => {}),
  endCoalesce: mock(() => {}),
  selectedMotionGraphicId: null as string | null,
  selectMotionGraphic: mock((_id: string) => {}),
  deselectMotionGraphic: mock(() => {}),
  removeMotionGraphic: mock((_id: string) => {}),
  seekTo: mock((_t: number) => {}),
  playhead: 0,
  playbackClock: { getSnapshot: () => studio.playhead, subscribe: () => () => {} },
  timelineSnapping: false,
  ...identity,
  editedTimeMap: { editedDurationSec: 60 },
  clipInfo: { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } },
  upgradePrompts: { motionGraphics: null, uploads: null },
  visualAssets: [],
  captionLayers: [],
  captionSceneCuts: [],
  aspectRatio: "9:16",
};
mock.module("./studio-shell", () => ({ useStudio: () => studio }));

let GraphicsLane: typeof import("./graphics-lane").GraphicsLane;
let motionGraphicRows: typeof import("./graphics-lane-model").motionGraphicRows;
let session: typeof import("./studio-editing-session");
let history: typeof import("./unified-editor-history");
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
  ({ GraphicsLane } = await import("./graphics-lane"));
  ({ motionGraphicRows } = await import("./graphics-lane-model"));
  session = await import("./studio-editing-session");
  history = await import("./unified-editor-history");
});

/** The Studio's real time mappers for a document holding these inserted scenes (composite anchors). */
function useScenes(sceneBlocks: Array<{ id: string; anchorSec: number; durationSec: number }>) {
  const document = { sceneBlocks } as unknown as EditorDocument;
  Object.assign(studio, {
    baseEditedToComposite: (t: number) => session.baseEditedToComposite(document, t),
    compositeToBaseEdited: (t: number) => session.compositeToBaseEdited(document, t),
    baseEditedRangeToComposite: (startSec: number, endSec: number) => session.baseEditedRangeToCompositeRanges(document, startSec, endSec),
    isInsertedSceneTime: (t: number) => session.insertedSceneAtCompositeTime(document, t) !== null,
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedMotionGraphicId = null;
  studio.timelineSnapping = false;
  studio.playhead = 0;
  Object.assign(studio, identity);
  for (const fn of [
    studio.setStudioEdits, studio.endCoalesce, studio.selectMotionGraphic,
    studio.deselectMotionGraphic, studio.removeMotionGraphic, studio.seekTo,
  ]) fn.mockReset();
});
afterAll(() => browser.happyDOM.abort());

function seed(graphics: Array<{ id: string; templateId?: string; startSec: number; endSec: number }>) {
  studio.studioEdits = {
    ...studioEditsSchema.parse({}),
    motionGraphics: graphics.map((graphic) => studioMotionGraphicSchema.parse({ templateId: "big-number-classic", ...graphic })),
  };
}

let mountedPxPerSec = PX_PER_SEC;

/** Renders the lane from the Studio as it stands now (the timeline re-renders it after every store change). */
function renderLane() {
  const { rows } = motionGraphicRows(studio.studioEdits.motionGraphics, 60);
  root?.render(
    <ChakraProvider value={system}>
      <GraphicsLane left={40} top={120} width={600} height={55} rows={rows} pxPerSec={mountedPxPerSec} guideTop={-96} guideHeight={240} />
    </ChakraProvider>,
  );
}

async function mount(pxPerSec = PX_PER_SEC) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  mountedPxPerSec = pxPerSec;
  await act(async () => renderLane());
  return container;
}

const block = (container: Element, id: string) => container.querySelector(`[data-graphic-block="${id}"]`) as unknown as HTMLElement;

function pointer(type: string, init: { clientX: number; button?: number; buttons?: number; pointerId?: number }) {
  const { pointerId = 1, ...rest } = init;
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...rest });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

/** Replays every write in order, as the Studio store would. */
function edited(): StudioEdits {
  return studio.setStudioEdits.mock.calls.reduce((edits, [update]) => update(edits), studio.studioEdits);
}

test("blocks show the template name; overlapping graphics stack, disjoint ones share a row", async () => {
  seed([
    { id: "a", startSec: 0, endSec: 5 },
    { id: "b", templateId: "reply-to-comment-classic", startSec: 3, endSec: 8 },
    { id: "c", startSec: 6, endSec: 9 },
  ]);
  const container = await mount();
  expect(block(container, "a").textContent).toContain("Big number");
  expect(block(container, "b").textContent).toContain("Reply to comment");
  expect([block(container, "a").dataset.row, block(container, "b").dataset.row, block(container, "c").dataset.row]).toEqual(["0", "1", "0"]);
  expect(block(container, "b").style.left).toBe("30px");
  expect(block(container, "b").style.width).toBe("50px");
});

test("a click selects and seeks into the graphic when the playhead is outside", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 121, buttons: 0 }));
  });
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith("a");
  // Paused, the seek waits for the family programs the first time, then lands inside the graphic.
  await act(async () => {
    await (await import("./motion-graphic-scene")).motionGraphicPrograms.load();
  });
  expect(studio.seekTo).toHaveBeenCalledTimes(1);
  const shown = studio.seekTo.mock.calls[0]![0];
  // Past the block's first frame (nothing drawn yet): its settled hold.
  expect(shown).toBeGreaterThan(10);
  expect(shown).toBeLessThan(15);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
});

test("a click with the playhead inside selects without seeking", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  studio.playhead = 12;
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 120, buttons: 0 }));
  });
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith("a");
  expect(studio.seekTo).not.toHaveBeenCalled();
});

test("dragging moves the block, clamped to the clip, as one coalesced gesture", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 220 }));
    // 70 s to the right would leave the clip: it stops at the end.
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 820 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 820, buttons: 0 }));
  });
  const keys = studio.setStudioEdits.mock.calls.map(([, key]) => key);
  expect(keys).toEqual(["motion-graphic-retime-move-a", "motion-graphic-retime-move-a"]);
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 55, endSec: 60 });
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  expect(studio.seekTo).not.toHaveBeenCalled();
});

test("the grips trim each end, never under 1 s", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  const left = block(container, "a").querySelector('[data-grip="left"]') as unknown as HTMLElement;
  await act(async () => {
    left.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    left.dispatchEvent(pointer("pointermove", { clientX: 80 }));
    left.dispatchEvent(pointer("pointerup", { clientX: 80, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 8, endSec: 15 });
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBe("motion-graphic-retime-start-a");

  studio.setStudioEdits.mockReset();
  const right = block(container, "a").querySelector('[data-grip="right"]') as unknown as HTMLElement;
  await act(async () => {
    right.dispatchEvent(pointer("pointerdown", { clientX: 150 }));
    right.dispatchEvent(pointer("pointermove", { clientX: 50 }));
    right.dispatchEvent(pointer("pointerup", { clientX: 50, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 10, endSec: 11 });
});

test("with snapping on, an edge snaps to the playhead and another block's edge, showing a guide", async () => {
  seed([
    { id: "a", startSec: 10, endSec: 15 },
    { id: "b", startSec: 30, endSec: 35 },
  ]);
  studio.timelineSnapping = true;
  studio.playhead = 20;
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    // Start 19.6 is within 8 px (0.8 s) of the playhead at 20.
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 216 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 20, endSec: 25 });
  const guide = container.querySelector('[data-graphics-lane] > [aria-hidden="true"]') as unknown as HTMLElement;
  expect(guide?.style.left).toBe("200px");
  await act(async () => {
    // End 30.4 snaps to b's start at 30.
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 274 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 274, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 25, endSec: 30 });
  expect(container.querySelector('[data-graphics-lane] > [aria-hidden="true"]')).toBeNull();
});

test("right-click selects and offers Duplicate and Delete", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(new browser.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 130, clientY: 10 }));
  });
  expect(studio.selectMotionGraphic).toHaveBeenCalledWith("a");
  const menu = () => browser.document.querySelector('[aria-label="Motion graphic actions"]');
  expect(menu()?.textContent).toContain("Big number");
  const button = (label: string) => [...(menu()?.querySelectorAll("button") ?? [])].find((el) => el.textContent?.includes(label)) as unknown as HTMLButtonElement;

  await act(async () => { button("Duplicate").click(); });
  await until(() => edited().motionGraphics.length === 2);
  const after = edited().motionGraphics;
  expect(after).toHaveLength(2);
  expect(after[1]).toMatchObject({ templateId: "big-number-classic", startSec: 15, endSec: 20 });
  expect(studio.selectMotionGraphic).toHaveBeenLastCalledWith(after[1]!.id);

  await act(async () => {
    block(container, "a").dispatchEvent(new browser.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 130, clientY: 10 }));
  });
  await act(async () => { button("Delete").click(); });
  expect(studio.removeMotionGraphic).toHaveBeenCalledWith("a");
});

test("an unknown template renders greyed as Template unavailable and can only be deleted", async () => {
  seed([{ id: "x", templateId: "retired-template", startSec: 2, endSec: 12 }]);
  const container = await mount();
  expect(block(container, "x").textContent).toContain("Template unavailable");
  await act(async () => {
    block(container, "x").dispatchEvent(new browser.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 10 }));
  });
  const menu = browser.document.querySelector('[aria-label="Motion graphic actions"]');
  expect(menu?.textContent).toContain("Delete");
  expect(menu?.textContent).not.toContain("Duplicate");
});

test("a click on empty lane space seeks and deselects", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  const lane = container.querySelector("[data-graphics-lane]") as unknown as HTMLElement;
  await act(async () => {
    lane.dispatchEvent(new browser.MouseEvent("click", { bubbles: true, cancelable: true, clientX: 300 }));
  });
  expect(studio.seekTo).toHaveBeenCalledWith(30);
  expect(studio.deselectMotionGraphic).toHaveBeenCalled();
});

// ─── Review fixes (review-07.md) ─────────────────────────────────────────────

/** Wires the store to the Studio's real undo history; returns how many undo steps it holds. */
function realHistory() {
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: 60, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [], studioEdits: studio.studioEdits, brollUrl: null, deletedRanges: [],
  });
  let state = history.createUnifiedEditorHistory(document, []);
  studio.setStudioEdits.mockImplementation((update, coalesceKey) => {
    const studioEdits = update(state.doc.present.studioEdits);
    state = history.applyUnifiedEditorAction(state, { kind: "document", action: { type: "setStudioEdits", studioEdits }, coalesceKey });
    studio.studioEdits = state.doc.present.studioEdits as StudioEdits;
    renderLane();
  });
  studio.endCoalesce.mockImplementation(() => {
    state = history.applyUnifiedEditorAction(state, { kind: "endCoalesce" });
  });
  return { steps: () => state.doc.past.length, present: () => state.doc.present.studioEdits };
}

test("lost pointer capture ends the drag: the next drag of the same graphic is its own undo step", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const store = realHistory();
  const container = await mount();
  const lane = container.querySelector("[data-graphics-lane]") as unknown as HTMLElement;
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 140 }));
    // Another element takes the capture; the release then happens outside the lane.
    block(container, "a").dispatchEvent(pointer("lostpointercapture", { clientX: 140, buttons: 0 }));
    // A held-button move over the lane no longer drives the dead gesture.
    lane.dispatchEvent(pointer("pointermove", { clientX: 300 }));
  });
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  expect(store.present().motionGraphics[0]).toMatchObject({ startSec: 12, endSec: 17 });
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 140 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 160 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 160, buttons: 0 }));
    // The capture release after pointerup must not close a second, empty step.
    block(container, "a").dispatchEvent(pointer("lostpointercapture", { clientX: 160, buttons: 0 }));
  });
  expect(store.steps()).toBe(2);
  expect(studio.endCoalesce).toHaveBeenCalledTimes(2);
  expect(store.present().motionGraphics[0]).toMatchObject({ startSec: 14, endSec: 19 });
});

test("pointercancel ends the drag and closes its undo step once", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const store = realHistory();
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 140 }));
    block(container, "a").dispatchEvent(pointer("pointercancel", { clientX: 140, buttons: 0 }));
    block(container, "a").dispatchEvent(pointer("lostpointercapture", { clientX: 140, buttons: 0 }));
  });
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
  expect(store.steps()).toBe(1);
});

test("another pointer neither drives nor ends the drag", async () => {
  seed([{ id: "a", startSec: 10, endSec: 15 }]);
  const container = await mount();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 120 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 500, pointerId: 2 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 500, buttons: 0, pointerId: 2 }));
    block(container, "a").dispatchEvent(pointer("lostpointercapture", { clientX: 500, buttons: 0, pointerId: 2 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(studio.endCoalesce).not.toHaveBeenCalled();
  await act(async () => {
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 140 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 140, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 12, endSec: 17 });
  expect(studio.endCoalesce).toHaveBeenCalledTimes(1);
});

test("at minimum zoom touching 1 s graphics keep their true width, and their whole body moves", async () => {
  seed([
    { id: "a", startSec: 0, endSec: 1 },
    { id: "b", startSec: 1, endSec: 2 },
  ]);
  // 80 px/s × the minimum zoom 0.05.
  const container = await mount(4);
  const [a, b] = [block(container, "a"), block(container, "b")];
  expect([a.dataset.row, b.dataset.row]).toEqual(["0", "0"]);
  expect([a.style.left, a.style.width, b.style.left, b.style.width]).toEqual(["0px", "4px", "4px", "4px"]);
  // No grips: every press on the block is on its body.
  expect(a.querySelector("[data-grip]")).toBeNull();
  expect(b.querySelector("[data-grip]")).toBeNull();
  await act(async () => {
    b.dispatchEvent(pointer("pointerdown", { clientX: 46 }));
    b.dispatchEvent(pointer("pointermove", { clientX: 66 }));
    b.dispatchEvent(pointer("pointerup", { clientX: 66, buttons: 0 }));
  });
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBe("motion-graphic-retime-move-b");
  expect(edited().motionGraphics[1]).toMatchObject({ startSec: 6, endSec: 7 });
});

test("a narrow block's grips leave its middle to move it", async () => {
  seed([{ id: "a", startSec: 10, endSec: 12 }]);
  const container = await mount();
  const a = block(container, "a");
  expect(a.style.width).toBe("20px");
  const grips = [...a.querySelectorAll("[data-grip]")] as unknown as HTMLElement[];
  expect(grips.map((grip) => grip.style.width)).toEqual(["5px", "5px"]);
  await act(async () => {
    a.dispatchEvent(pointer("pointerdown", { clientX: 150 }));
    a.dispatchEvent(pointer("pointermove", { clientX: 170 }));
    a.dispatchEvent(pointer("pointerup", { clientX: 170, buttons: 0 }));
  });
  expect(studio.setStudioEdits.mock.calls[0]![1]).toBe("motion-graphic-retime-move-a");
});

test("an end meeting an inserted scene is drawn before the scene, and its grip trims from there", async () => {
  // A 2 s scene at composite 5 s (base anchor 5 s).
  useScenes([{ id: "s", anchorSec: 5, durationSec: 2 }]);
  seed([{ id: "a", startSec: 1, endSec: 5 }]);
  const container = await mount();
  const a = block(container, "a");
  expect([a.style.left, a.style.width]).toEqual(["10px", "40px"]);
  const right = a.querySelector('[data-grip="right"]') as unknown as HTMLElement;
  await act(async () => {
    right.dispatchEvent(pointer("pointerdown", { clientX: 90 }));
    // 1 s to the left of the drawn end (composite 5 s) is base 4 s, not a step inside the scene.
    right.dispatchEvent(pointer("pointermove", { clientX: 80 }));
    right.dispatchEvent(pointer("pointerup", { clientX: 80, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]).toMatchObject({ startSec: 1, endSec: 4 });
});

test("a start after an intro scene and a block spanning a midroll are drawn on their visible frames", async () => {
  useScenes([
    { id: "intro", anchorSec: 0, durationSec: 2 },
    { id: "mid", anchorSec: 7, durationSec: 3 },
  ]);
  // Intro: base 0 → composite 2. Midroll: base anchor 5 → composite 7–10.
  seed([
    { id: "a", startSec: 0, endSec: 3 },
    { id: "b", startSec: 4, endSec: 8 },
  ]);
  const container = await mount();
  expect([block(container, "a").style.left, block(container, "a").style.width]).toEqual(["20px", "30px"]);
  // b shows 6–7 s and 10–13 s composite: one block from 60 px to 130 px, the scene masked over it.
  expect([block(container, "b").style.left, block(container, "b").style.width]).toEqual(["60px", "70px"]);
});

test("a playhead inside an inserted scene is no snap target", async () => {
  useScenes([{ id: "s", anchorSec: 5, durationSec: 2 }]);
  seed([{ id: "a", startSec: 10, endSec: 12 }]);
  studio.timelineSnapping = true;
  // Composite 6 s is inside the scene; it maps to base 5 s.
  studio.playhead = 6;
  const container = await mount();
  await act(async () => {
    // The block starts at composite 12 s; 4.7 s left is composite 7.3 s = base 5.3 s, near base 5 s.
    block(container, "a").dispatchEvent(pointer("pointerdown", { clientX: 160 }));
    block(container, "a").dispatchEvent(pointer("pointermove", { clientX: 113 }));
    block(container, "a").dispatchEvent(pointer("pointerup", { clientX: 113, buttons: 0 }));
  });
  expect(edited().motionGraphics[0]!.startSec).toBeCloseTo(5.3, 6);
});

/** Acts until `done()` holds (an insert awaits the programs before it writes), at most about 3 s. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 150 && !done(); tries++) await act(async () => { await Bun.sleep(20); });
}
