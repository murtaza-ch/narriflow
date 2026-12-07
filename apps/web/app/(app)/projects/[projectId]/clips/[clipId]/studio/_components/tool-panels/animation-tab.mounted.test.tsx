import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, type StudioAnimations, studioEditsSchema } from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * The Animation tab with real React in happy-dom: a tile inserts one block at the playhead as one undo step and selects
 * it, Auto zoom turns on, retypes and turns off as one step each, a plan without the feature opens the upgrade dialog
 * and writes nothing, and clearing always writes.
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
  upgrades: { tier?: string | null; headline?: string }[];
  writes: { next: StudioAnimations; coalesceKey: string | undefined }[];
  selected: (string | null)[];
  toasts: { title?: string }[];
}
const calls: Calls = { upgrades: [], writes: [], selected: [], toasts: [] };
let fields: Record<string, unknown> = {};
let editorDocument: ReturnType<typeof makeDocument>;

mock.module("../studio-shell", () => ({ useStudio: () => fields }));
// Module mocks outlive this file: each keeps its module's real exports (loaded once the DOM exists), and `afterAll`
// puts the real module back.
let realUpgrade: typeof import("@/app/(app)/_components/upgrade");
let realToaster: typeof import("@narriflow/ui/components/toaster");

beforeAll(async () => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    const value = (win as unknown as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : typeof value === "function" && key === "getComputedStyle" ? value.bind(win) : value;
  }
  const extra: Record<string, unknown> = {
    ResizeObserver: FakeResizeObserver,
    CSS: { supports: () => true },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => undefined,
  };
  for (const [key, value] of Object.entries(extra)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
  win.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;
  realUpgrade = { ...(await import("@/app/(app)/_components/upgrade")) };
  realToaster = { ...(await import("@narriflow/ui/components/toaster")) };
  const realUseUpgrade = realUpgrade.useUpgrade;
  const realCreate = realToaster.toaster.create.bind(realToaster.toaster);
  mock.module("@/app/(app)/_components/upgrade", () => ({
    ...realUpgrade,
    useUpgrade: () => ({ ...realUseUpgrade(), openUpgrade: (prompt: { tier?: string | null; headline?: string }) => calls.upgrades.push(prompt) }),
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
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const manual = (n: number, startSec: number, endSec: number) => ({ id: uuid(n), type: "zoom-in" as const, startSec, endSec, auto: false });
const placed = (n: number, startSec: number, endSec: number, type: "punch-in" | "slow-push" = "slow-push") => ({ id: uuid(n), type, startSec, endSec, auto: true });

/** Six five-word sentences over 30 s: the first is the hook, so the rule always finds a point on this clip. */
function makeDocument(animations: StudioAnimations, speech: boolean) {
  const utterances = speech
    ? Array.from({ length: 6 }, (_, index) => {
        const startSec = index * 5;
        const words = ["this", "is", "plain", "sentence", `s${String.fromCharCode(97 + index)}.`].map((word, wordIndex) => ({ word, startSec: startSec + wordIndex * 0.35, endSec: startSec + wordIndex * 0.35 + 0.3, confidence: null }));
        return { index, speaker: 0, speakerLabel: "Speaker 1", startSec, endSec: words[4]!.endSec, text: words.map((w) => w.word).join(" "), confidence: null, words };
      })
    : [];
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 30,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: utterances,
    studioEdits: studioEditsSchema.parse({ animations }),
    brollUrl: null,
    deletedRanges: [],
  });
}

const OFF: StudioAnimations = { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] };

interface Setup {
  tier: "free" | "creator" | "pro";
  animations?: StudioAnimations;
  playhead?: number;
  speech?: boolean;
  noTrack?: boolean;
}

async function mount(setup: Setup) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { studioUpgradePrompts } = await import("../studio-upgrade");
  const { AnimationTab } = await import("./animation-tab");
  const animations = setup.animations ?? OFF;
  editorDocument = makeDocument(animations, setup.speech ?? true);
  for (const list of [calls.upgrades, calls.writes, calls.selected, calls.toasts] as unknown[][]) list.length = 0;
  fields = {
    studioEdits: { animations },
    setStudioEdits: (updater: (prev: { animations: StudioAnimations }) => { animations: StudioAnimations }, coalesceKey?: string) => {
      calls.writes.push({ next: updater({ animations }).animations, coalesceKey });
      return { accepted: true };
    },
    getEditorDocument: () => editorDocument,
    playbackClock: { getSnapshot: () => setup.playhead ?? 0, getServerSnapshot: () => 0, subscribe: () => () => undefined },
    compositeToBaseEdited: (sec: number) => sec,
    selectAnimationBlock: (id: string | null) => calls.selected.push(id),
    clipInfo: { canUseTransitions: setup.tier !== "free", canUseAutoZoom: setup.tier === "pro", captionLanguage: "en" },
    upgradePrompts: studioUpgradePrompts(setup.tier, null),
    layoutTrack: setup.noTrack ? null : { aspect: "9:16", evidenceStatus: "available", scenes: [], seams: [] },
    brollUrl: null,
    brollPreviewAsset: null,
    editedTimeMap: { editedDurationSec: 30 },
  };
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const errors: unknown[] = [];
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  flushSync(() => root.render(React.createElement(ChakraProvider, { value: system }, React.createElement(AnimationTab))));
  const q = <T extends Element>(selector: string) => host.querySelector(selector) as unknown as T;
  return {
    host,
    errors,
    q,
    tile: (type: string) => q<HTMLElement>(`[data-animation-tile="${type}"]`),
    click: (element: Element | null) => flushSync(() => element?.dispatchEvent(new win.MouseEvent("click", { bubbles: true }))),
    toggle: () => q<HTMLElement>('[role="switch"]'),
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

describe("custom animation tiles", () => {
  test("six custom tiles and the two Auto zoom styles, none of them pressed except the stored style", async () => {
    const view = await mount({ tier: "pro" });
    for (const type of ["cross-fade", "cross-zoom", "zoom-in", "zoom-out", "fade-in", "fade-out", "punch-in", "slow-push"]) expect(view.tile(type)).not.toBeNull();
    expect(view.tile("zoom-in").getAttribute("aria-pressed")).toBeNull();
    expect(view.tile("slow-push").getAttribute("aria-pressed")).toBe("true");
    expect(view.tile("punch-in").getAttribute("aria-pressed")).toBe("false");
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("a click inserts one manual block at the playhead as one write, and selects it", async () => {
    const view = await mount({ tier: "creator", playhead: 4.2 });
    view.click(view.tile("cross-zoom"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next.blocks).toEqual([{ id: expect.any(String), type: "cross-zoom", startSec: 4.2, endSec: 5.2, auto: false }]);
    expect(calls.selected).toEqual([calls.writes[0]!.next.blocks[0]!.id]);
    await view.unmount();
  });

  test("a click never retypes the selected block: it adds after the block under the playhead", async () => {
    const animations: StudioAnimations = { ...OFF, blocks: [manual(1, 4, 6)] };
    const view = await mount({ tier: "creator", animations, playhead: 5 });
    view.click(view.tile("fade-out"));
    expect(calls.writes[0]!.next.blocks.map((b) => [b.type, b.startSec, b.endSec])).toEqual([["zoom-in", 4, 6], ["fade-out", 6, 7]]);
    await view.unmount();
  });

  test("no room, and the block cap, say so and write nothing", async () => {
    const tight = await mount({ tier: "creator", animations: { ...OFF, blocks: [manual(1, 4, 6), manual(2, 6.1, 9)] }, playhead: 5 });
    tight.click(tight.tile("zoom-in"));
    expect(calls.writes).toEqual([]);
    expect(calls.selected).toEqual([]);
    expect(calls.toasts[0]?.title).toBe("No room for an animation here");
    await tight.unmount();
    const full = await mount({ tier: "creator", animations: { ...OFF, blocks: Array.from({ length: 40 }, (_, index) => manual(index + 1, index * 0.7, index * 0.7 + 0.5)) }, playhead: 29 });
    full.click(full.tile("zoom-in"));
    expect(calls.writes).toEqual([]);
    expect(calls.toasts[0]?.title).toBe("Animation limit reached");
    await full.unmount();
  });

  test("without the Transitions feature a tile opens the upgrade dialog and writes nothing", async () => {
    const view = await mount({ tier: "free" });
    view.click(view.tile("zoom-in"));
    expect(calls.upgrades).toHaveLength(1);
    expect(calls.upgrades[0]).toMatchObject({ tier: "creator", headline: "Upgrade to add transitions" });
    expect(calls.writes).toEqual([]);
    expect(calls.selected).toEqual([]);
    await view.unmount();
  });
});

describe("Auto zoom", () => {
  test("turning it on is one write: enabled, with the planned blocks merged around the manual ones", async () => {
    const animations: StudioAnimations = { ...OFF, blocks: [manual(1, 20, 21)] };
    const view = await mount({ tier: "pro", animations });
    view.click(view.toggle());
    expect(calls.writes).toHaveLength(1);
    const next = calls.writes[0]!.next;
    expect(next.autoZoom).toEqual({ enabled: true, style: "slow-push" });
    expect(next.blocks.some((block) => block.auto)).toBe(true);
    expect(next.blocks.filter((block) => !block.auto)).toEqual(animations.blocks);
    expect(next.blocks.map((b) => b.startSec)).toEqual([...next.blocks.map((b) => b.startSec)].sort((a, b) => a - b));
    expect(calls.toasts).toEqual([]);
    expect(calls.upgrades).toEqual([]);
    await view.unmount();
  });

  test("with nothing to place it is still on, and says so", async () => {
    const view = await mount({ tier: "pro", speech: false });
    view.click(view.toggle());
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next).toEqual({ autoZoom: { enabled: true, style: "slow-push" }, blocks: [] });
    expect(calls.toasts[0]?.title).toBe("No zoom points found");
    await view.unmount();
  });

  test("a style tile while on retypes every auto block in one write; while off it only stores the style", async () => {
    const on: StudioAnimations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [placed(1, 2, 4), manual(2, 8, 9), placed(3, 12, 14)] };
    const view = await mount({ tier: "pro", animations: on });
    view.click(view.tile("punch-in"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next.blocks.map((b) => b.type)).toEqual(["punch-in", "zoom-in", "punch-in"]);
    expect(calls.writes[0]!.next.autoZoom).toEqual({ enabled: true, style: "punch-in" });
    await view.unmount();
    const off = await mount({ tier: "pro", animations: { ...OFF, blocks: [placed(1, 2, 4)] } });
    off.click(off.tile("punch-in"));
    expect(calls.writes).toHaveLength(1);
    expect(calls.writes[0]!.next).toEqual({ autoZoom: { enabled: false, style: "punch-in" }, blocks: [placed(1, 2, 4)] });
    await off.unmount();
  });

  test("turning it off removes the auto blocks only, and it can be on with none left", async () => {
    const view = await mount({ tier: "pro", animations: { autoZoom: { enabled: true, style: "slow-push" }, blocks: [placed(1, 2, 4), manual(2, 8, 9)] } });
    expect(view.toggle().getAttribute("aria-checked")).toBe("true");
    view.click(view.toggle());
    expect(calls.writes[0]!.next).toEqual({ autoZoom: { enabled: false, style: "slow-push" }, blocks: [manual(2, 8, 9)] });
    await view.unmount();
    const empty = await mount({ tier: "pro", animations: { autoZoom: { enabled: true, style: "slow-push" }, blocks: [] } });
    expect(empty.toggle().getAttribute("aria-checked")).toBe("true");
    empty.click(empty.toggle());
    expect(calls.writes[0]!.next.autoZoom.enabled).toBe(false);
    await empty.unmount();
  });

  test("it waits for the preview's plan, and writes nothing without one", async () => {
    const view = await mount({ tier: "pro", noTrack: true });
    view.click(view.toggle());
    expect(calls.writes).toEqual([]);
    expect(calls.toasts[0]?.title).toBe("The preview is still loading");
    await view.unmount();
  });

  test("on Creator the switch carries a Pro badge, and turning it on opens the Pro upgrade and writes nothing", async () => {
    const view = await mount({ tier: "creator" });
    expect(view.host.textContent).toContain("Pro");
    view.click(view.toggle());
    expect(calls.upgrades).toHaveLength(1);
    expect(calls.upgrades[0]).toMatchObject({ tier: "pro", headline: "Upgrade to use Auto zoom" });
    expect(calls.writes).toEqual([]);
    await view.unmount();
  });

  test("on Pro there is no badge", async () => {
    const view = await mount({ tier: "pro" });
    expect(view.host.textContent).not.toMatch(/\bPro\b/);
    await view.unmount();
  });

  test("a downgraded plan can still turn Auto zoom off, and store a style while it is off", async () => {
    const stale: StudioAnimations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [placed(1, 2, 4)] };
    const view = await mount({ tier: "free", animations: stale });
    view.click(view.toggle());
    expect(calls.upgrades).toEqual([]);
    expect(calls.writes[0]!.next).toEqual({ autoZoom: { enabled: false, style: "slow-push" }, blocks: [] });
    await view.unmount();
    const off = await mount({ tier: "free" });
    off.click(off.tile("punch-in"));
    expect(calls.upgrades).toEqual([]);
    expect(calls.writes[0]!.next.autoZoom).toEqual({ enabled: false, style: "punch-in" });
    await off.unmount();
  });

  test("a downgraded plan that is still on cannot retype the blocks: the style tile opens the Transitions upgrade", async () => {
    const stale: StudioAnimations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [placed(1, 2, 4)] };
    const view = await mount({ tier: "free", animations: stale });
    view.click(view.tile("punch-in"));
    expect(calls.upgrades[0]).toMatchObject({ headline: "Upgrade to add transitions" });
    expect(calls.writes).toEqual([]);
    await view.unmount();
  });
});
