import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { type StudioEdits, motionGraphicFamilies, motionGraphicTemplates, studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

const browser = new Window({ url: "http://localhost:3000/studio" });
const creatorPrompt = { tier: "creator" as const, headline: "Upgrade to use motion graphics", highlight: "Motion graphics" };
const template = motionGraphicTemplates[0]!;

const studio = {
  studioEdits: studioEditsSchema.parse({}) as StudioEdits,
  setStudioEdits: mock((_update: unknown, _key?: string) => {}),
  endCoalesce: mock(() => {}),
  selectedMotionGraphicId: null as string | null,
  selectMotionGraphic: mock((_id: string) => {}),
  removeMotionGraphic: mock((_id: string) => {}),
  playbackClock: { getSnapshot: () => 3, subscribe: () => () => {} },
  compositeToBaseEdited: (t: number) => t,
  baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
  editedTimeMap: { editedDurationSec: 30 },
  clipInfo: { canUseMotionGraphics: true },
  upgradePrompts: { motionGraphics: null as typeof creatorPrompt | null },
  seekTo: mock((_t: number) => {}),
};
const openUpgrade = mock((_prompt: unknown) => {});
mock.module("../studio-shell", () => ({ useStudio: () => studio }));
mock.module("@/app/(app)/_components/upgrade", () => ({ useUpgrade: () => ({ openUpgrade, currentTier: "free", billingMode: "billing", canManageBilling: true }) }));

let GraphicsPanel: typeof import("./graphics-panel").GraphicsPanel;
let ColorField: typeof import("./color-field").ColorField;
let showGraphicsPanelView: typeof import("../graphics-panel-view").showGraphicsPanelView;
let keyBelongsToTarget: typeof import("../studio-shortcut-target").keyBelongsToTarget;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let system: typeof import("@narriflow/ui/theme").system;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;

/** The shell's playback shortcut, behind the same gate the shell uses. */
const togglePlay = mock(() => {});
function shellKeys(event: KeyboardEvent) {
  if (keyBelongsToTarget(event)) return;
  if (event.key === " ") {
    event.preventDefault();
    togglePlay();
  }
}

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator,
    HTMLElement: browser.HTMLElement, HTMLInputElement: browser.HTMLInputElement, HTMLButtonElement: browser.HTMLButtonElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, MouseEvent: browser.MouseEvent,
    KeyboardEvent: browser.KeyboardEvent, FocusEvent: browser.FocusEvent, PointerEvent: browser.PointerEvent,
    MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, CSS: browser.CSS,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ ChakraProvider } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ GraphicsPanel } = await import("./graphics-panel"));
  ({ ColorField } = await import("./color-field"));
  ({ showGraphicsPanelView } = await import("../graphics-panel-view"));
  ({ keyBelongsToTarget } = await import("../studio-shortcut-target"));
  browser.addEventListener("keydown", shellKeys as unknown as EventListener);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedMotionGraphicId = null;
  studio.clipInfo = { canUseMotionGraphics: true };
  studio.upgradePrompts = { motionGraphics: null };
  for (const fn of [studio.setStudioEdits, studio.endCoalesce, studio.selectMotionGraphic, studio.removeMotionGraphic, studio.seekTo, openUpgrade, togglePlay]) fn.mockReset();
});
afterAll(() => browser.happyDOM.abort());

async function mount(node: React.ReactNode) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  await act(async () => root?.render(<ChakraProvider value={system}>{node}</ChakraProvider>));
}

const button = (label: string) => {
  const found = browser.document.querySelector(`button[aria-label="${label}"]`) as unknown as HTMLButtonElement | null;
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};

/**
 * A key pressed on a focused button, with the browser's default action (happy-dom has none): Enter
 * activates on keydown, Space on keyup; either only when the keydown's default was not prevented.
 */
async function press(target: HTMLButtonElement, key: " " | "Enter") {
  target.focus();
  await act(async () => {
    const down = new browser.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(down as unknown as Event);
    if (key === " ") target.dispatchEvent(new browser.KeyboardEvent("keyup", { key, bubbles: true, cancelable: true }) as unknown as Event);
    if (!down.defaultPrevented) target.click();
  });
}

test("Space and Enter on an entitled tile add the template; Space never plays the video", async () => {
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  await press(tile, " ");
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.selectMotionGraphic).toHaveBeenCalledTimes(1);
  expect(togglePlay).not.toHaveBeenCalled();
  await press(tile, "Enter");
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(2);
  expect(togglePlay).not.toHaveBeenCalled();
  expect(openUpgrade).not.toHaveBeenCalled();
});

test("Space and Enter on a locked tile open the upgrade dialog and add nothing", async () => {
  studio.clipInfo = { canUseMotionGraphics: false };
  studio.upgradePrompts = { motionGraphics: creatorPrompt };
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  expect(tile.getAttribute("aria-haspopup")).toBe("dialog");
  await press(tile, " ");
  await press(tile, "Enter");
  expect(openUpgrade).toHaveBeenCalledTimes(2);
  expect(openUpgrade.mock.calls[0]![0]).toEqual(creatorPrompt);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(togglePlay).not.toHaveBeenCalled();
});

test("Space on the page itself still plays", async () => {
  await act(async () => {
    browser.document.body.dispatchEvent(new browser.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }) as unknown as Event);
  });
  expect(togglePlay).toHaveBeenCalledTimes(1);
});

test("after a downgrade Duplicate opens the upgrade dialog; Delete still removes", async () => {
  studio.studioEdits = { ...studioEditsSchema.parse({}), motionGraphics: [studioMotionGraphicSchema.parse({ id: "g1", templateId: template.id, startSec: 2, endSec: 6 })] };
  studio.selectedMotionGraphicId = "g1";
  studio.clipInfo = { canUseMotionGraphics: false };
  studio.upgradePrompts = { motionGraphics: creatorPrompt };
  showGraphicsPanelView("settings");
  await mount(<GraphicsPanel />);
  const actions = [...browser.document.querySelectorAll("button")] as unknown as HTMLButtonElement[];
  const duplicate = actions.find((candidate) => candidate.textContent?.startsWith("Duplicate"))!;
  expect(duplicate.getAttribute("aria-haspopup")).toBe("dialog");
  await press(duplicate, "Enter");
  expect(openUpgrade).toHaveBeenCalledTimes(1);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  const remove = actions.find((candidate) => candidate.textContent === "Delete")!;
  await act(async () => remove.click());
  expect(studio.removeMotionGraphic).toHaveBeenCalledWith("g1");
});

test("closing the colour picker ends the colour edit", async () => {
  const family = motionGraphicFamilies.find((candidate) => candidate.colours.length > 0)!;
  const onChangeEnd = mock(() => {});
  await mount(<ColorField compact label={family.colours[0]!.label} value="#112233" onChange={() => {}} onChangeEnd={onChangeEnd} />);
  const trigger = button(`${family.colours[0]!.label} color`);
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(onChangeEnd).not.toHaveBeenCalled();
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(onChangeEnd).toHaveBeenCalledTimes(1);
});
