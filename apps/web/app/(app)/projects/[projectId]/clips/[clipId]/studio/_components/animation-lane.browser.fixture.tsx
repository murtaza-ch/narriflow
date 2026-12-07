import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { captionPresetSchema, type EditorDocument, editorDocumentSchema, studioEditsSchema, type StudioEdits } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { baseEditedRangeToCompositeRanges, compositeToBaseEdited } from "./studio-editing-session";

/** A document whose only part that matters here is its inserted Scene Blocks (the timeline maps through them). */
function documentWith(scenes: Array<{ anchorSec: number; durationSec: number }>): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 60,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}),
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks: scenes.map((scene) => ({
      id: crypto.randomUUID(),
      schemaVersion: 1,
      ...scene,
      content: { kind: "color", color: "#111827" },
      motion: { entrance: "none", exit: "none" },
      templateSnapshot: null,
    })),
  });
}
let editorDocument = documentWith([]);

const browser = new Window({ url: "http://localhost:3000/studio" });
const PX_PER_SEC = 10;
const TRANSITIONS_PROMPT = { tier: "creator", headline: "Upgrade to add transitions", highlight: "Transitions" };
const studio = {
  studioEdits: studioEditsSchema.parse({}),
  selectedAnimationBlockId: null as string | null,
  selectAnimationBlock: mock((_id: string | null) => {}),
  deleteSelectedAnimationBlock: mock(() => {}),
  setStudioEdits: mock((_update: unknown) => {}),
  endCoalesce: mock(() => {}),
  seekTo: mock((_t: number) => {}),
  baseEditedRangeToComposite: (startSec: number, endSec: number) => baseEditedRangeToCompositeRanges(editorDocument, startSec, endSec),
  compositeToBaseEdited: (t: number) => compositeToBaseEdited(editorDocument, t),
  clipInfo: { canUseTransitions: true },
  upgradePrompts: { transitions: TRANSITIONS_PROMPT as unknown },
};
const openUpgrade = mock((_prompt: unknown) => {});
mock.module("./studio-shell", () => ({ useStudio: () => studio }));
mock.module("@/app/(app)/_components/upgrade", () => ({ useUpgrade: () => ({ openUpgrade }) }));
mock.module("./tool-panels/audio-library", () => ({ useAudioApi: () => null, fetchAudioPlayback: async () => null }));

let AnimationLane: typeof import("./animation-lane").AnimationLane;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator,
    HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
    Event: browser.Event, MouseEvent: browser.MouseEvent, MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver, CSS: browser.CSS,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ AnimationLane } = await import("./animation-lane"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedAnimationBlockId = null;
  editorDocument = documentWith([]);
  studio.clipInfo = { canUseTransitions: true };
  for (const fn of [studio.selectAnimationBlock, studio.deleteSelectedAnimationBlock, studio.setStudioEdits, studio.endCoalesce, studio.seekTo, openUpgrade]) fn.mockReset();
});
afterAll(() => browser.happyDOM.abort());

async function mount(pxPerSec = PX_PER_SEC) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => {
    root?.render(
      <ChakraProvider value={system}>
        <AnimationLane left={40} top={24} width={600} height={24} pxPerSec={pxPerSec} clipDurationSec={60} timelineDurationSec={60 + 4} visibleRange={{ startSec: 0, endSec: 60 }} />
      </ChakraProvider>,
    );
  });
  return container;
}

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";
const ID_C = "00000000-0000-4000-8000-00000000000c";

function seed(blocks: Array<Record<string, unknown>>) {
  studio.studioEdits = studioEditsSchema.parse({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks } });
}

function pointer(type: string, init: { clientX: number; button?: number; buttons?: number }) {
  const event = new browser.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: 1, ...init });
  Object.defineProperty(event, "pointerId", { value: 1 });
  return event;
}

function lastEdit(): StudioEdits {
  const calls = studio.setStudioEdits.mock.calls;
  const update = calls[calls.length - 1]![0] as (edits: StudioEdits) => StudioEdits;
  return update(studio.studioEdits);
}

const find = (container: Element, selector: string) => container.querySelector(selector) as unknown as HTMLElement;
const menu = () => browser.document.querySelector('[aria-label="Animation block actions"]') as unknown as HTMLElement | null;
const button = (root: HTMLElement | null, text: string) =>
  [...(root?.querySelectorAll("button") ?? [])].find((element) => element.textContent?.includes(text)) as unknown as HTMLElement | undefined;

async function rightClick(block: HTMLElement) {
  await act(async () => {
    block.dispatchEvent(new browser.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 150, clientY: 10 }));
  });
}

test("an empty lane says what to do, and draws no block", async () => {
  const container = await mount();
  expect(container.textContent).toContain("Pick an animation");
  expect(container.querySelector("[data-animation-block]")).toBeNull();
});

test("a manual block shows its effect name; an auto block adds a marker; the selected one is pressed", async () => {
  seed([
    { id: ID_A, type: "cross-fade", startSec: 10, endSec: 20, auto: false },
    { id: ID_B, type: "slow-push", startSec: 30, endSec: 40, auto: true },
  ]);
  studio.selectedAnimationBlockId = ID_B;
  const container = await mount();
  const manual = find(container, `[data-animation-block="${ID_A}"]`);
  const marked = find(container, `[data-animation-block="${ID_B}"]`);
  expect(manual.textContent).toContain("Cross fade");
  expect(manual.querySelector("[data-animation-auto-mark]")).toBeNull();
  expect(manual.getAttribute("aria-pressed")).toBe("false");
  expect(marked.textContent).toContain("Slow push");
  expect(marked.querySelector("[data-animation-auto-mark]")).not.toBeNull();
  expect(marked.getAttribute("aria-label")).toContain("auto zoom");
  expect(marked.getAttribute("aria-pressed")).toBe("true");
  // Blocks sit where their time is.
  expect(manual.style.left).toBe("100px");
  expect(manual.style.width).toBe("100px");
});

test("a click selects the block and seeks to the click point, with no write", async () => {
  seed([{ id: ID_A, type: "zoom-in", startSec: 10, endSec: 30, auto: false }]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 150 }));
    block.dispatchEvent(pointer("pointerup", { clientX: 150, buttons: 0 }));
  });
  expect(studio.selectAnimationBlock).toHaveBeenCalledWith(ID_A);
  expect(studio.seekTo).toHaveBeenCalledWith(15);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("a drag past a neighbour commits once on pointer up, in the gap on the far side", async () => {
  seed([
    { id: ID_A, type: "zoom-in", startSec: 10, endSec: 20, auto: false },
    { id: ID_B, type: "fade-out", startSec: 40, endSec: 50, auto: false },
  ]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 150 }));
    block.dispatchEvent(pointer("pointermove", { clientX: 300 }));
    block.dispatchEvent(pointer("pointermove", { clientX: 460 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  await act(async () => { block.dispatchEvent(pointer("pointerup", { clientX: 460, buttons: 0 })); });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastEdit().animations.blocks.map((b) => [b.id, b.startSec, b.endSec, b.type, b.auto])).toEqual([
    [ID_B, 40, 50, "fade-out", false],
    [ID_A, 50, 60, "zoom-in", false],
  ]);
  expect(studio.endCoalesce).toHaveBeenCalled();
});

test("a drop that lands where the block was writes nothing", async () => {
  seed([
    { id: ID_A, type: "zoom-in", startSec: 10, endSec: 20, auto: false },
    { id: ID_B, type: "fade-out", startSec: 20, endSec: 30, auto: false },
  ]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 150 }));
    // Five seconds right: the pointer is over B's start, nearer A's own gap, so A clamps back to where it was.
    block.dispatchEvent(pointer("pointermove", { clientX: 200 }));
    block.dispatchEvent(pointer("pointerup", { clientX: 200, buttons: 0 }));
  });
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("the left grip resizes the block and keeps its type and auto", async () => {
  seed([{ id: ID_A, type: "punch-in", startSec: 10, endSec: 30, auto: true }]);
  const container = await mount();
  const grip = find(container, '[data-animation-grip="left"]');
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 130 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 130, buttons: 0 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastEdit().animations.blocks).toEqual([{ id: ID_A, type: "punch-in", startSec: 13, endSec: 30, auto: true }]);
});

test("the right grip clamps at the next block", async () => {
  seed([
    { id: ID_A, type: "zoom-in", startSec: 10, endSec: 20, auto: false },
    { id: ID_B, type: "zoom-out", startSec: 25, endSec: 30, auto: false },
  ]);
  const container = await mount();
  const grip = find(container, `[data-animation-block="${ID_A}"] [data-animation-grip="right"]`);
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 200 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 400 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 400, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ id: ID_A, startSec: 10, endSec: 25 });
});

test("right-click on an auto block offers the style switch and Delete; a manual block offers Delete only", async () => {
  seed([
    { id: ID_A, type: "cross-fade", startSec: 10, endSec: 20, auto: false },
    { id: ID_B, type: "slow-push", startSec: 30, endSec: 40, auto: true },
  ]);
  const container = await mount();
  await rightClick(find(container, `[data-animation-block="${ID_B}"]`));
  expect(studio.selectAnimationBlock).toHaveBeenCalledWith(ID_B);
  expect(menu()?.textContent).toContain("Punch in");
  expect(menu()?.textContent).toContain("Slow push");
  expect(menu()?.textContent).toContain("Delete");
  expect(button(menu(), "Slow push")?.getAttribute("aria-pressed")).toBe("true");
  expect(button(menu(), "Punch in")?.getAttribute("aria-pressed")).toBe("false");
  // The menu closes with Escape, then a manual block's own menu opens.
  await act(async () => {
    menu()?.dispatchEvent(new browser.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await rightClick(find(container, `[data-animation-block="${ID_A}"]`));
  expect(menu()?.textContent).toContain("Delete");
  expect(menu()?.textContent).not.toContain("Punch in");
  expect(menu()?.textContent).not.toContain("Slow push");
});

test("the style switch retypes that one auto block as one write", async () => {
  seed([{ id: ID_B, type: "slow-push", startSec: 30, endSec: 40, auto: true }, { id: ID_C, type: "slow-push", startSec: 45, endSec: 50, auto: true }]);
  const container = await mount();
  await rightClick(find(container, `[data-animation-block="${ID_B}"]`));
  await act(async () => { button(menu(), "Punch in")?.click(); });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastEdit().animations.blocks.map((b) => [b.id, b.type, b.auto])).toEqual([[ID_B, "punch-in", true], [ID_C, "slow-push", true]]);
  expect(openUpgrade).not.toHaveBeenCalled();
});

test("without the transitions feature the style switch opens the upgrade dialog, while move, resize and Delete still write", async () => {
  studio.clipInfo = { canUseTransitions: false };
  seed([{ id: ID_B, type: "slow-push", startSec: 30, endSec: 40, auto: true }]);
  const container = await mount();
  await rightClick(find(container, `[data-animation-block="${ID_B}"]`));
  await act(async () => { button(menu(), "Punch in")?.click(); });
  expect(openUpgrade).toHaveBeenCalledWith(TRANSITIONS_PROMPT);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();

  const block = find(container, `[data-animation-block="${ID_B}"]`);
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 350 }));
    block.dispatchEvent(pointer("pointermove", { clientX: 250 }));
    block.dispatchEvent(pointer("pointerup", { clientX: 250, buttons: 0 }));
  });
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(lastEdit().animations.blocks[0]).toMatchObject({ id: ID_B, startSec: 20, endSec: 30, auto: true, type: "slow-push" });

  await rightClick(block);
  await act(async () => { button(menu(), "Delete")?.click(); });
  expect(studio.deleteSelectedAnimationBlock).toHaveBeenCalledTimes(1);
  expect(openUpgrade).toHaveBeenCalledTimes(1);
});

// ── Blocks around inserted Scene Blocks ──────────────────────────────────────

test("a block that ends exactly at a Scene Block's anchor stops there, with its right handle on the true end", async () => {
  // A 2 s scene sits at base 5 (composition 5 to 7). The block is base 0 to 5: it is not drawn through the scene.
  editorDocument = documentWith([{ anchorSec: 5, durationSec: 2 }]);
  seed([{ id: ID_A, type: "zoom-in", startSec: 0, endSec: 5, auto: false }]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  expect(block.style.left).toBe("0px");
  expect(block.style.width).toBe("50px");
  expect(container.querySelectorAll(`[data-animation-fragment="${ID_A}"]`)).toHaveLength(0);
  expect(block.querySelector('[data-animation-grip="right"]')).not.toBeNull();
  const grip = find(container, '[data-animation-grip="right"]');
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 50 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 30 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 30, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ id: ID_A, startSec: 0, endSec: 3 });
});

test("a block that starts at a Scene Block's anchor begins after the scene", async () => {
  editorDocument = documentWith([{ anchorSec: 5, durationSec: 2 }]);
  seed([{ id: ID_A, type: "zoom-in", startSec: 5, endSec: 8, auto: false }]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  expect(block.style.left).toBe("70px");
  expect(block.style.width).toBe("30px");
  expect(container.querySelectorAll(`[data-animation-fragment="${ID_A}"]`)).toHaveLength(0);
});

test("a block that spans a Scene Block is drawn in two pieces, with handles only on its true ends", async () => {
  // Base 3 to 8 over a scene at base 5: composition 3 to 5, then 7 to 10.
  editorDocument = documentWith([{ anchorSec: 5, durationSec: 2 }]);
  seed([{ id: ID_A, type: "zoom-in", startSec: 3, endSec: 8, auto: false }]);
  const container = await mount();
  const first = find(container, `[data-animation-block="${ID_A}"]`);
  const second = find(container, `[data-animation-fragment="${ID_A}"]`);
  expect([first.style.left, first.style.width]).toEqual(["30px", "20px"]);
  expect([second.style.left, second.style.width]).toEqual(["70px", "30px"]);
  expect(container.querySelectorAll("[data-animation-grip]")).toHaveLength(2);
  expect(first.querySelector('[data-animation-grip="left"]')).not.toBeNull();
  expect(first.querySelector('[data-animation-grip="right"]')).toBeNull();
  expect(second.querySelector('[data-animation-grip="right"]')).not.toBeNull();
  expect(second.querySelector('[data-animation-grip="left"]')).toBeNull();
  // Only the first piece is the button; both pieces take a press.
  expect(container.querySelectorAll('[role="button"]')).toHaveLength(1);
  await act(async () => {
    second.dispatchEvent(pointer("pointerdown", { clientX: 85 }));
    second.dispatchEvent(pointer("pointerup", { clientX: 85, buttons: 0 }));
  });
  expect(studio.selectAnimationBlock).toHaveBeenCalledWith(ID_A);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});

test("resizing the end back through the Scene Block works: into the scene it stops at the anchor, past it it follows", async () => {
  editorDocument = documentWith([{ anchorSec: 5, durationSec: 2 }]);
  seed([{ id: ID_A, type: "zoom-in", startSec: 3, endSec: 8, auto: false }]);
  const container = await mount();
  const grip = find(container, '[data-animation-grip="right"]');
  // Inside the scene (composition 6): the block ends at the anchor, base 5.
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 60 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 60, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ startSec: 3, endSec: 5 });
  studio.setStudioEdits.mockReset();
  // Before the scene (composition 4): base 4.
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 100 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 40 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 40, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ startSec: 3, endSec: 4 });
});

test("the start handle of a spanning block maps through the scene too", async () => {
  editorDocument = documentWith([{ anchorSec: 5, durationSec: 2 }]);
  seed([{ id: ID_A, type: "zoom-in", startSec: 3, endSec: 8, auto: false }]);
  const container = await mount();
  const grip = find(container, '[data-animation-grip="left"]');
  await act(async () => {
    grip.dispatchEvent(pointer("pointerdown", { clientX: 30 }));
    grip.dispatchEvent(pointer("pointermove", { clientX: 10 }));
    grip.dispatchEvent(pointer("pointerup", { clientX: 10, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ startSec: 1, endSec: 8 });
});

// ── Short blocks ─────────────────────────────────────────────────────────────

test("a 0.2 s block at the ordinary zoom keeps a body: grips take under a third of the width each, and the body moves", async () => {
  seed([{ id: ID_A, type: "zoom-in", startSec: 10, endSec: 10.2, auto: false }]);
  // 80 px per second: 16 px wide.
  const container = await mount(80);
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  const width = Number.parseFloat(block.style.width);
  expect(width).toBe(16);
  const grips = [...container.querySelectorAll("[data-animation-grip]")] as unknown as HTMLElement[];
  expect(grips).toHaveLength(2);
  for (const grip of grips) expect(Number.parseFloat(grip.style.width) * 3).toBeLessThanOrEqual(width);
  const body = width - grips.reduce((sum, grip) => sum + Number.parseFloat(grip.style.width), 0);
  expect(body).toBeGreaterThan(4);
  // A press on the body selects and seeks; it does not resize.
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 808 }));
    block.dispatchEvent(pointer("pointerup", { clientX: 808, buttons: 0 }));
  });
  expect(studio.selectAnimationBlock).toHaveBeenCalledWith(ID_A);
  expect(studio.seekTo).toHaveBeenCalledWith(10.1);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  // A drag from the body moves the whole block.
  await act(async () => {
    block.dispatchEvent(pointer("pointerdown", { clientX: 808 }));
    block.dispatchEvent(pointer("pointermove", { clientX: 888 }));
    block.dispatchEvent(pointer("pointerup", { clientX: 888, buttons: 0 }));
  });
  expect(lastEdit().animations.blocks[0]).toMatchObject({ startSec: 11, endSec: 11.2 });
});

test("at a reduced zoom a short block is drawn at the 14 px minimum, still with a body", async () => {
  seed([{ id: ID_A, type: "zoom-in", startSec: 10, endSec: 10.2, auto: false }]);
  const container = await mount(10);
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  const width = Number.parseFloat(block.style.width);
  expect(width).toBe(14);
  const grips = [...container.querySelectorAll("[data-animation-grip]")] as unknown as HTMLElement[];
  for (const grip of grips) expect(Number.parseFloat(grip.style.width) * 3).toBeLessThanOrEqual(width);
  expect(width - grips.reduce((sum, grip) => sum + Number.parseFloat(grip.style.width), 0)).toBeGreaterThanOrEqual(6);
});

test("a wide block keeps full 8 px grips", async () => {
  seed([{ id: ID_A, type: "zoom-in", startSec: 10, endSec: 20, auto: false }]);
  const container = await mount();
  for (const grip of container.querySelectorAll("[data-animation-grip]") as unknown as HTMLElement[]) expect(grip.style.width).toBe("8px");
});

// ── Keyboard ─────────────────────────────────────────────────────────────────

test("a block is a tab stop: Enter selects it, and Space is left to the Studio's play and pause", async () => {
  seed([{ id: ID_A, type: "zoom-in", startSec: 10, endSec: 20, auto: false }]);
  const container = await mount();
  const block = find(container, `[data-animation-block="${ID_A}"]`);
  expect(block.getAttribute("tabindex")).toBe("0");
  const press = async (key: string) => {
    const event = new browser.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => { block.dispatchEvent(event); });
    return event;
  };
  const space = await press(" ");
  expect(space.defaultPrevented).toBe(false);
  expect(studio.selectAnimationBlock).not.toHaveBeenCalled();
  const enter = await press("Enter");
  expect(enter.defaultPrevented).toBe(true);
  expect(studio.selectAnimationBlock).toHaveBeenCalledWith(ID_A);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
});
