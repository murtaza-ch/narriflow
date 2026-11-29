import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { studioEditsSchema, studioMotionGraphicSchema, type StudioEdits } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/studio" });
const PX_PER_SEC = 10;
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
  baseEditedToComposite: (t: number) => t,
  compositeToBaseEdited: (t: number) => t,
  baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
  editedTimeMap: { editedDurationSec: 60 },
  clipInfo: {},
  upgradePrompts: { motionGraphics: null },
};
mock.module("./studio-shell", () => ({ useStudio: () => studio }));

let GraphicsLane: typeof import("./graphics-lane").GraphicsLane;
let motionGraphicRows: typeof import("./graphics-lane-model").motionGraphicRows;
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
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedMotionGraphicId = null;
  studio.timelineSnapping = false;
  studio.playhead = 0;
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

async function mount() {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  const { rows } = motionGraphicRows(studio.studioEdits.motionGraphics, 60);
  await act(async () => {
    root?.render(
      <ChakraProvider value={system}>
        <GraphicsLane left={40} top={120} width={600} height={55} rows={rows} pxPerSec={PX_PER_SEC} guideTop={-96} guideHeight={240} />
      </ChakraProvider>,
    );
  });
  return container;
}

const block = (container: Element, id: string) => container.querySelector(`[data-graphic-block="${id}"]`) as unknown as HTMLElement;

function pointer(type: string, init: { clientX: number; button?: number; buttons?: number }) {
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...init });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

/** Replays every write in order, as the Studio store would. */
function edited(): StudioEdits {
  return studio.setStudioEdits.mock.calls.reduce((edits, [update]) => update(edits), studio.studioEdits);
}

test("blocks show the template name; overlapping graphics stack, disjoint ones share a row", async () => {
  seed([
    { id: "a", startSec: 0, endSec: 5 },
    { id: "b", templateId: "comment-reply-classic", startSec: 3, endSec: 8 },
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
  expect(studio.seekTo).toHaveBeenCalledWith(10);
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
