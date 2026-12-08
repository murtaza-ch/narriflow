import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { defaultStudioTransitions, type StudioTransitions } from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * The Transition tab with real React in happy-dom: a pick writes one undo step through the editing session and selects
 * the seam it landed on, a plan without the feature opens the upgrade dialog and writes nothing, removal always writes,
 * and a tile's demo draws on its own canvas with no React render following its clock.
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver", "CSSStyleSheet", "getComputedStyle"] as const;
const saved = new Map<string, unknown>();
let win: Window;

class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

interface Calls {
  upgrades: unknown[];
  writes: { next: StudioTransitions; coalesceKey: string | undefined }[];
  selected: (number | null)[];
  toasts: { title?: string }[];
  studioRenders: number;
}
const calls: Calls = { upgrades: [], writes: [], selected: [], toasts: [], studioRenders: 0 };
let fields: Record<string, unknown> = {};
let document: { studioEdits: { transitions: StudioTransitions } } = { studioEdits: { transitions: defaultStudioTransitions() } };

mock.module("../studio-shell", () => ({
  useStudio: () => {
    calls.studioRenders += 1;
    return fields;
  },
}));
// Module mocks outlive this file: each keeps its module's real exports (loaded once the DOM exists), and `afterAll`
// puts the real module back.
let realUpgrade: typeof import("@/app/(app)/_components/upgrade");
let realToaster: typeof import("@narriflow/ui/components/toaster");

/** The animation frames the demo asks for, run by hand. */
const frames: ((now: number) => void)[] = [];

beforeAll(async () => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    const value = (win as unknown as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : typeof value === "function" && key === "getComputedStyle" ? value.bind(win) : value;
  }
  const extra: Record<string, unknown> = {
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame: (callback: (now: number) => void) => frames.push(callback),
    cancelAnimationFrame: (id: number) => {
      frames[id - 1] = () => undefined;
    },
  };
  for (const [key, value] of Object.entries(extra)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
  // happy-dom lays nothing out: give every tile stage a size.
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
  win.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;
  // Copies: a module namespace follows its mock, so keep the real exports by value.
  realUpgrade = { ...(await import("@/app/(app)/_components/upgrade")) };
  realToaster = { ...(await import("@narriflow/ui/components/toaster")) };
  const realUseUpgrade = realUpgrade.useUpgrade;
  const realCreate = realToaster.toaster.create.bind(realToaster.toaster);
  mock.module("@/app/(app)/_components/upgrade", () => ({
    ...realUpgrade,
    useUpgrade: () => ({ ...realUseUpgrade(), openUpgrade: (prompt: unknown) => calls.upgrades.push(prompt) }),
  }));
  mock.module("@narriflow/ui/components/toaster", () => ({
    ...realToaster,
    toaster: {
      ...realToaster.toaster,
      create: (toast: { title?: string }) => {
        calls.toasts.push(toast);
        return realCreate(toast as never);
      },
    },
  }));
  saved.set("IS_REACT_ACT_ENVIRONMENT", (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false;
});

afterAll(async () => {
  mock.module("@/app/(app)/_components/upgrade", () => realUpgrade);
  mock.module("@narriflow/ui/components/toaster", () => realToaster);
  // React's scheduler may still have a task queued; let it run while `window` exists.
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

function seam(sec: number, extra: Partial<CompositionSeam> = {}): CompositionSeam {
  return {
    sourceMs: sec * 1000,
    editedSec: sec,
    compositionSec: sec,
    kind: "cut",
    leftSec: 10,
    rightSec: 10,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 5,
    record: null,
    transition: null,
    ...extra,
  };
}

interface Setup {
  can: boolean;
  seams?: CompositionSeam[];
  selected?: number | null;
  transitions?: StudioTransitions;
  playhead?: number;
}

async function mount(setup: Setup) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { studioUpgradePrompts } = await import("../studio-upgrade");
  const { TransitionTab } = await import("./transition-tab");
  const transitions = setup.transitions ?? defaultStudioTransitions();
  document = { studioEdits: { transitions } };
  calls.upgrades.length = 0;
  calls.writes.length = 0;
  calls.selected.length = 0;
  calls.toasts.length = 0;
  frames.length = 0;
  fields = {
    layoutTrack: { aspect: "9:16", evidenceStatus: "available", scenes: [], seams: setup.seams ?? [seam(10), seam(30)] },
    studioEdits: { transitions },
    setStudioEdits: (updater: (prev: { transitions: StudioTransitions }) => { transitions: StudioTransitions }, coalesceKey?: string) => {
      calls.writes.push({ next: updater({ transitions }).transitions, coalesceKey });
      return { accepted: true };
    },
    getEditorDocument: () => document,
    playbackClock: { getSnapshot: () => setup.playhead ?? 0, getServerSnapshot: () => 0, subscribe: () => () => undefined },
    selectedSeamSourceMs: setup.selected ?? null,
    selectSeam: (key: number | null) => calls.selected.push(key),
    endCoalesce: () => undefined,
    clipInfo: { canUseTransitions: setup.can },
    upgradePrompts: studioUpgradePrompts(setup.can ? "creator" : "free", null),
  };
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const errors: unknown[] = [];
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  flushSync(() => root.render(React.createElement(ChakraProvider, { value: system }, React.createElement(TransitionTab))));
  const q = <T extends Element>(selector: string) => host.querySelector(selector) as unknown as T;
  const click = (element: Element | null) => flushSync(() => element?.dispatchEvent(new win.MouseEvent("click", { bubbles: true })));
  return {
    host,
    errors,
    q,
    tile: (type: string) => q<HTMLElement>(`[data-transition-tile="${type}"]`),
    click,
    switchEl: () => q<HTMLElement>('[role="switch"]'),
    findText: (text: string) => [...host.querySelectorAll("button, [role=button]")].find((element) => element.textContent?.includes(text)) ?? null,
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

describe("the Transition tab, mounted", () => {
  test("a pick on the selected seam is one write, and keeps the seam selected", async () => {
    const view = await mount({ can: true, selected: 10_000 });
    view.click(view.tile("slide-left"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next.seams).toEqual([{ sourceMs: 10_000, type: "slide-left", durationSec: 0.5 }]);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("with no selection a pick lands on the nearest open seam to the playhead and selects it", async () => {
    const view = await mount({ can: true, playhead: 28 });
    view.click(view.tile("blur"));
    expect(calls.writes[0]!.next.seams).toEqual([{ sourceMs: 30_000, type: "blur", durationSec: 0.5 }]);
    expect(calls.selected).toEqual([30_000]);
    await view.unmount();
  });

  test("None with Auto transitions on writes a none record; with it off it removes the record", async () => {
    const stored: StudioTransitions = { auto: { enabled: true, type: "flash-black" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    const autoOn = await mount({ can: true, selected: 10_000, transitions: stored, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    autoOn.click(autoOn.tile("none"));
    expect(calls.writes[0]!.next.seams).toEqual([{ sourceMs: 10_000, type: "none", durationSec: 0.5 }]);
    await autoOn.unmount();
    const autoOff: StudioTransitions = { auto: { enabled: false, type: "flash-black" }, seams: stored.seams };
    const off = await mount({ can: true, selected: 10_000, transitions: autoOff, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    off.click(off.tile("none"));
    expect(calls.writes[0]!.next.seams).toEqual([]);
    await off.unmount();
  });

  test("Apply to all is one write across every open seam", async () => {
    const view = await mount({ can: true, selected: 10_000, seams: [seam(10, { record: { sourceMs: 10_000, type: "wink", durationSec: 0.8 }, transition: { type: "wink", durationSec: 0.8, source: "manual" } }), seam(20, { eligible: false }), seam(30)], transitions: { auto: { enabled: false, type: "flash-black" }, seams: [{ sourceMs: 10_000, type: "wink", durationSec: 0.8 }] } });
    view.click(view.findText("to all"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next.seams).toEqual([
      { sourceMs: 10_000, type: "wink", durationSec: 0.8 },
      { sourceMs: 30_000, type: "wink", durationSec: 0.8 },
    ]);
    await view.unmount();
  });

  test("a blocked seam refuses with its reason and writes nothing", async () => {
    const view = await mount({ can: true, selected: 10_000, seams: [seam(10, { blockedBy: "broll" })] });
    view.click(view.tile("blur"));
    expect(calls.writes).toEqual([]);
    expect(calls.toasts[0]?.title).toBe("This cut can't take a transition");
    await view.unmount();
  });

  test("without the feature: tiles, Apply to all and turning Auto on open the upgrade dialog and write nothing", async () => {
    const view = await mount({ can: false, selected: 10_000 });
    view.click(view.tile("blur"));
    view.click(view.findText("to all"));
    view.click(view.switchEl());
    expect(calls.upgrades).toHaveLength(3);
    expect(calls.upgrades[0]).toMatchObject({ tier: "creator", headline: "Upgrade to add transitions" });
    expect(calls.writes).toEqual([]);
    await view.unmount();
  });

  test("without the feature, removal still writes: None, the Auto switch off, and Remove all", async () => {
    const stored: StudioTransitions = { auto: { enabled: true, type: "blur" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    const view = await mount({ can: false, selected: 10_000, transitions: stored, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    view.click(view.tile("none"));
    view.click(view.switchEl());
    view.click(view.findText("Remove all transitions"));
    expect(calls.upgrades).toEqual([]);
    expect(calls.writes).toHaveLength(3);
    expect(calls.writes[0]!.next.seams).toEqual([{ sourceMs: 10_000, type: "none", durationSec: 0.5 }]);
    expect(calls.writes[1]!.next.auto.enabled).toBe(false);
    expect(calls.writes[2]!.next).toEqual({ auto: { enabled: false, type: "blur" }, seams: [] });
    await view.unmount();
  });

  test("Remove all transitions also clears the seam selection", async () => {
    const stored: StudioTransitions = { auto: { enabled: false, type: "blur" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    const view = await mount({ can: true, selected: 10_000, transitions: stored, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    view.click(view.findText("Remove all transitions"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.selected).toEqual([null]);
    await view.unmount();
  });

  test("the target readout shows only for a selected seam", async () => {
    const none = await mount({ can: true, seams: [seam(10), seam(30)] });
    expect(none.q("[data-seam-readout]")).toBeNull();
    await none.unmount();
    const picked = await mount({ can: true, selected: 10_000, seams: [seam(10), seam(30)] });
    expect(picked.q("[data-seam-readout]")?.textContent).toContain("Cut at 0:10");
    await picked.unmount();
  });

  test("a seam that became blocked or too short still loses its transition to None and Delete, on a plan without the feature", async () => {
    const stored: StudioTransitions = { auto: { enabled: false, type: "flash-black" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    for (const state of [{ blockedBy: "broll" }, { eligible: false }] as const) {
      const view = await mount({ can: false, selected: 10_000, transitions: stored, seams: [seam(10, { ...state, record: stored.seams[0]! })] });
      view.click(view.tile("none"));
      expect(calls.upgrades).toEqual([]);
      expect(calls.toasts).toEqual([]);
      expect(calls.writes).toHaveLength(1);
      expect(calls.writes[0]!.next.seams).toEqual([]);
      await view.unmount();
    }
  });

  test("the locked duration slider swallows only the keys that change its value", async () => {
    const stored: StudioTransitions = { auto: { enabled: false, type: "flash-black" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    const view = await mount({ can: false, selected: 10_000, transitions: stored, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    const thumb = view.q<HTMLElement>('[role="slider"]');
    expect(thumb).not.toBeNull();
    const press = (key: string) => {
      const event = new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      thumb.dispatchEvent(event);
      return event;
    };
    // Navigation and the Studio's shortcuts go through untouched, and no upgrade dialog opens.
    for (const key of ["Tab", "Escape", "Delete", "Backspace", " ", "d", "Enter"]) {
      const event = press(key);
      expect(event.defaultPrevented).toBe(false);
      expect(calls.upgrades).toEqual([]);
    }
    // Every key that would move the value opens the upgrade instead, and the value does not move.
    for (const [index, key] of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].entries()) {
      const event = press(key);
      expect(event.defaultPrevented).toBe(true);
      expect(calls.upgrades).toHaveLength(index + 1);
    }
    expect(calls.writes).toEqual([]);
    await view.unmount();
  });

  test("the unlocked slider is not intercepted", async () => {
    const stored: StudioTransitions = { auto: { enabled: false, type: "flash-black" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] };
    const view = await mount({ can: true, selected: 10_000, transitions: stored, seams: [seam(10, { record: stored.seams[0]!, transition: { type: "blur", durationSec: 0.5, source: "manual" } })] });
    const event = new win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    view.q<HTMLElement>('[role="slider"]').dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(calls.upgrades).toEqual([]);
    await view.unmount();
  });

  test("a tile's demo draws on its own canvas: hovering renders nothing of the tab", async () => {
    const view = await mount({ can: true });
    const tile = view.tile("slide-left");
    // The demo is a canvas the shared WebGL renderer draws into (happy-dom has no WebGL: the still's CSS shows).
    expect(tile.querySelector("canvas")).not.toBeNull();
    const rendersBefore = calls.studioRenders;
    flushSyncEvent(tile, "pointerover");
    for (const frame of [...frames]) frame(performance.now() + 500);
    flushSyncEvent(tile, "pointerout");
    expect(calls.studioRenders).toBe(rendersBefore);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });
});

function flushSyncEvent(element: Element, type: string) {
  element.dispatchEvent(new win.Event(type, { bubbles: true }));
}
