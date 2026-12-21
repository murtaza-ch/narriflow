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
  clipInfo: { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } },
  upgradePrompts: { motionGraphics: null as typeof creatorPrompt | null },
  visualAssets: [],
  seekTo: mock((_t: number) => {}),
  captionLayers: [],
  captionSceneCuts: [],
  aspectRatio: "9:16",
};
const openUpgrade = mock((_prompt: unknown) => {});
mock.module("../studio-shell", () => ({ useStudio: () => studio }));
mock.module("@/app/(app)/_components/upgrade", () => ({ useUpgrade: () => ({ openUpgrade, currentTier: "free", billingMode: "billing", canManageBilling: true }) }));

let GraphicsPanel: typeof import("./graphics-panel").GraphicsPanel;
let ColorField: typeof import("./color-field").ColorField;
let showGraphicsPanelView: typeof import("../graphics-panel-view").showGraphicsPanelView;
let keyBelongsToTarget: typeof import("../studio-shortcut-target").keyBelongsToTarget;
let isPlaybackSpace: typeof import("../studio-shortcut-target").isPlaybackSpace;
let ChakraProvider: typeof import("@chakra-ui/react").ChakraProvider;
let Box: typeof import("@chakra-ui/react").Box;
let system: typeof import("@narriflow/ui/theme").system;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;

/** The shell's playback and seeking shortcuts (studio-shell.tsx), behind the same gates the shell uses. */
const togglePlay = mock(() => {});
let spaceTaken = false;
/** Space plays from the capture phase, before a focused control can take it; its key up is swallowed too. */
function shellSpaceDown(event: KeyboardEvent) {
  if (!isPlaybackSpace(event)) return;
  event.preventDefault();
  event.stopPropagation();
  spaceTaken = true;
  if (!event.repeat) togglePlay();
}
function shellSpaceUp(event: KeyboardEvent) {
  if (event.key !== " " || !spaceTaken) return;
  spaceTaken = false;
  event.preventDefault();
  event.stopPropagation();
}
const shellSeek = mock((_to: number) => {});
const PLAYHEAD = 10;
const DURATION = 60;
function shellKeys(event: KeyboardEvent) {
  if (keyBelongsToTarget(event)) return;
  switch (event.key) {
    case "ArrowRight":
      event.preventDefault();
      shellSeek(PLAYHEAD + (event.shiftKey ? 5 : 1 / 30));
      break;
    case "ArrowLeft":
      event.preventDefault();
      shellSeek(PLAYHEAD - (event.shiftKey ? 5 : 1 / 30));
      break;
    case "Home":
      event.preventDefault();
      shellSeek(0);
      break;
    case "End":
      event.preventDefault();
      shellSeek(DURATION);
      break;
  }
}

/** The viewer's reduced-motion setting, switchable mid-test like the OS toggle (happy-dom's own never changes). */
const reducedMotion = {
  matches: false,
  listeners: new Set<() => void>(),
  set(matches: boolean) {
    reducedMotion.matches = matches;
    for (const listener of reducedMotion.listeners) listener();
  },
};
const realMatchMedia = browser.matchMedia.bind(browser);
browser.matchMedia = ((query: string) => {
  if (query !== "(prefers-reduced-motion: reduce)") return realMatchMedia(query);
  return {
    media: query,
    get matches() {
      return reducedMotion.matches;
    },
    addEventListener: (_type: string, listener: () => void) => reducedMotion.listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => reducedMotion.listeners.delete(listener),
  };
}) as unknown as typeof browser.matchMedia;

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
  ({ ChakraProvider, Box } = await import("@chakra-ui/react"));
  ({ system } = await import("@narriflow/ui/theme"));
  ({ GraphicsPanel } = await import("./graphics-panel"));
  ({ ColorField } = await import("./color-field"));
  ({ showGraphicsPanelView } = await import("../graphics-panel-view"));
  ({ keyBelongsToTarget, isPlaybackSpace } = await import("../studio-shortcut-target"));
  browser.addEventListener("keydown", shellSpaceDown as unknown as EventListener, { capture: true });
  browser.addEventListener("keyup", shellSpaceUp as unknown as EventListener, { capture: true });
  browser.addEventListener("keydown", shellKeys as unknown as EventListener);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  browser.document.body.replaceChildren();
  studio.studioEdits = studioEditsSchema.parse({});
  studio.selectedMotionGraphicId = null;
  studio.clipInfo = { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } };
  studio.upgradePrompts = { motionGraphics: null };
  reducedMotion.matches = false;
  for (const fn of [studio.setStudioEdits, studio.endCoalesce, studio.selectMotionGraphic, studio.removeMotionGraphic, studio.seekTo, openUpgrade, togglePlay, shellSeek]) fn.mockReset();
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
 * activates on keydown, Space on keyup; either only when that key event's default was not prevented.
 */
async function press(target: HTMLButtonElement, key: " " | "Enter") {
  await act(async () => target.focus());
  await act(async () => {
    const down = new browser.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(down as unknown as Event);
    if (key === "Enter") {
      if (!down.defaultPrevented) target.click();
      return;
    }
    const up = new browser.KeyboardEvent("keyup", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(up as unknown as Event);
    if (!down.defaultPrevented && !up.defaultPrevented) target.click();
  });
}

test("Enter on an entitled tile adds the template; Space on it plays the video and adds nothing", async () => {
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  await press(tile, " ");
  expect(togglePlay).toHaveBeenCalledTimes(1);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  await press(tile, "Enter");
  await until(() => studio.setStudioEdits.mock.calls.length === 1);
  expect(studio.setStudioEdits).toHaveBeenCalledTimes(1);
  expect(studio.selectMotionGraphic).toHaveBeenCalledTimes(1);
  expect(togglePlay).toHaveBeenCalledTimes(1);
  expect(openUpgrade).not.toHaveBeenCalled();
});

test("tiles show lazy posters, and only the tile pointed at or focused paints its graphic live", async () => {
  const { motionGraphicPosterUrl } = await import("@/app/(app)/_shared/motion-graphic-previews");
  const { graphicsLibrarySections } = await import("./graphics-panel-model");
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const [first, second] = motionGraphicTemplates;
  const posters = [...browser.document.querySelectorAll("[data-tile-preview] img")];
  expect(posters.length).toBe(motionGraphicTemplates.length);
  for (const poster of posters) expect(poster.getAttribute("loading")).toBe("lazy");
  // Under All the library groups templates by category (`graphicsLibrarySections`), in the catalogue's order within each.
  const shown = graphicsLibrarySections("", "all").flatMap((section) => section.templates);
  expect(posters.map((poster) => poster.getAttribute("src"))).toEqual(shown.map((entry) => motionGraphicPosterUrl(entry.id)));
  expect(browser.document.querySelectorAll("video").length).toBe(0);
  const live = () => [...browser.document.querySelectorAll("[data-tile-live]")].map((layer) => layer.closest("button")?.getAttribute("aria-label"));
  expect(live()).toEqual([]);
  const a = button(`Add ${first!.name}`);
  const b = button(`Add ${second!.name}`);
  await act(async () => void a.dispatchEvent(new browser.PointerEvent("pointerover", { bubbles: true }) as unknown as Event));
  expect(live()).toEqual([`Add ${first!.name}`]);
  await act(async () => b.focus());
  expect(live()).toEqual([`Add ${second!.name}`]);
  await act(async () => b.blur());
  expect(live()).toEqual([]);
  await act(async () => void a.dispatchEvent(new browser.PointerEvent("pointerover", { bubbles: true }) as unknown as Event));
  await act(async () => void a.dispatchEvent(new browser.PointerEvent("pointerout", { bubbles: true, relatedTarget: browser.document.body as unknown as EventTarget }) as unknown as Event));
  expect(live()).toEqual([]);
});

const pointAt = (tile: HTMLButtonElement) => act(async () => void tile.dispatchEvent(new browser.PointerEvent("pointerover", { bubbles: true }) as unknown as Event));
const liveCount = () => browser.document.querySelectorAll("[data-tile-live]").length;

test("with reduced motion on, pointing at or focusing a tile shows only its poster", async () => {
  reducedMotion.matches = true;
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  await pointAt(tile);
  await act(async () => tile.focus());
  expect(liveCount()).toBe(0);
  expect(browser.document.querySelectorAll("[data-tile-preview] img").length).toBe(motionGraphicTemplates.length);
});

test("turning reduced motion on stops the playing graphic at once, and it stays stopped", async () => {
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const [first, second] = motionGraphicTemplates;
  const a = button(`Add ${first!.name}`);
  await pointAt(a);
  expect(liveCount()).toBe(1);
  await act(async () => reducedMotion.set(true));
  expect(liveCount()).toBe(0);
  await pointAt(button(`Add ${second!.name}`));
  await act(async () => a.focus());
  expect(liveCount()).toBe(0);
  // Turned off again: nothing resumes by itself, and the next tile pointed at plays.
  await act(async () => reducedMotion.set(false));
  expect(liveCount()).toBe(0);
  await pointAt(button(`Add ${second!.name}`));
  expect(liveCount()).toBe(1);
});

test("Enter on a locked tile opens the upgrade dialog and adds nothing; Space plays", async () => {
  studio.clipInfo = { canUseMotionGraphics: false, renderFrameRate: { numerator: 30, denominator: 1 } };
  studio.upgradePrompts = { motionGraphics: creatorPrompt };
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  expect(tile.getAttribute("aria-haspopup")).toBe("dialog");
  await press(tile, " ");
  await press(tile, "Enter");
  expect(openUpgrade).toHaveBeenCalledTimes(1);
  expect(openUpgrade.mock.calls[0]![0]).toEqual(creatorPrompt);
  expect(studio.setStudioEdits).not.toHaveBeenCalled();
  expect(togglePlay).toHaveBeenCalledTimes(1);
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
  studio.clipInfo = { canUseMotionGraphics: false, renderFrameRate: { numerator: 30, denominator: 1 } };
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

/** A key on a focused element, as the browser sends it (keydown only: no activation here). */
async function key(target: Element, name: string, init: { shiftKey?: boolean } = {}) {
  await act(async () => (target as unknown as HTMLElement).focus());
  const event = new browser.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    target.dispatchEvent(event as unknown as Event);
  });
  return event;
}

/**
 * The focusable elements the Studio already had, with their own key handlers as they are in the
 * source: a timeline text chip (timeline.tsx: a role=button div that takes Enter/Space to select) and
 * a transcript word (word-utterance.tsx: a role=button span that takes Enter/F2 to edit, Space to seek).
 */
function ExistingFocusables({ onChip, onWord }: { onChip: () => void; onWord: (key: string) => void }) {
  return (
    <div>
      <Box
        role="button"
        tabIndex={0}
        aria-label="Text chip"
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          onChip();
        }}
      />
      <Box
        as="span"
        role="button"
        tabIndex={0}
        aria-label="Transcript word"
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === "F2" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            onWord(event.key);
          }
        }}
      >
        word
      </Box>
      <Box role="slider" tabIndex={0} aria-label="Hue" aria-valuenow={0} />
    </div>
  );
}

const byLabel = (label: string) => {
  const found = browser.document.querySelector(`[aria-label="${label}"]`);
  if (!found) throw new Error(`no element "${label}"`);
  return found as unknown as Element;
};

test("a focused timeline chip keeps Enter, Space plays, and arrows, Shift+arrows and Home/End still seek", async () => {
  const onChip = mock(() => {});
  await mount(<ExistingFocusables onChip={onChip} onWord={() => {}} />);
  const chip = byLabel("Text chip");
  await key(chip, "Enter");
  await key(chip, " ");
  expect(onChip).toHaveBeenCalledTimes(1);
  expect(togglePlay).toHaveBeenCalledTimes(1);
  await key(chip, "ArrowRight");
  await key(chip, "ArrowLeft", { shiftKey: true });
  await key(chip, "Home");
  await key(chip, "End");
  expect(shellSeek.mock.calls.map(([to]) => to)).toEqual([PLAYHEAD + 1 / 30, PLAYHEAD - 5, 0, DURATION]);
});

test("a focused transcript word keeps Enter, Space plays, and arrows and Home/End still seek", async () => {
  const onWord = mock((_key: string) => {});
  await mount(<ExistingFocusables onChip={() => {}} onWord={onWord} />);
  const word = byLabel("Transcript word");
  await key(word, "Enter");
  await key(word, " ");
  expect(onWord.mock.calls.map(([name]) => name)).toEqual(["Enter"]);
  await key(word, "ArrowLeft");
  await key(word, "End");
  expect(shellSeek.mock.calls.map(([to]) => to)).toEqual([PLAYHEAD - 1 / 30, DURATION]);
  expect(togglePlay).toHaveBeenCalledTimes(1);
});

test("Space on a focused tile plays instead of pressing it, and its arrows and Home/End still seek", async () => {
  showGraphicsPanelView("library");
  await mount(<GraphicsPanel />);
  const tile = button(`Add ${template.name}`);
  await key(tile, "ArrowRight");
  await key(tile, "Home");
  expect(shellSeek.mock.calls.map(([to]) => to)).toEqual([PLAYHEAD + 1 / 30, 0]);
  const space = await key(tile, " ");
  expect(space.defaultPrevented).toBe(true);
  expect(togglePlay).toHaveBeenCalledTimes(1);
});

test("a focused slider keeps its arrows and Home/End: no seeking", async () => {
  await mount(<ExistingFocusables onChip={() => {}} onWord={() => {}} />);
  const slider = byLabel("Hue");
  for (const name of ["ArrowLeft", "ArrowRight", "Home", "End"]) await key(slider, name);
  expect(shellSeek).not.toHaveBeenCalled();
});

/** Acts until `done()` holds (an insert awaits the programs before it writes), at most about 3 s. */
async function until(done: () => boolean) {
  for (let tries = 0; tries < 150 && !done(); tries++) await act(async () => { await Bun.sleep(20); });
}
