import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { captionPresetSchema, editorDocumentSchema, motionGraphicTemplates, type StudioEdits, studioEditsSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { applyUnifiedEditorAction, createUnifiedEditorHistory } from "./unified-editor-history";

/**
 * A pending placement measured on one preview is dropped when the preview changes under it without a history change
 * (wave 2 re-review F1f): the target's aspect ratio, the loaded brand fonts, the render's frame grid. The command hook
 * stays mounted, as in the Studio, so its renders between the insert and the measurement are real.
 */

const browser = new Window({ url: "http://localhost:3000/studio" });
const lowerThird = motionGraphicTemplates.find((candidate) => candidate.defaults.centerY === 68)!;

let history = createUnifiedEditorHistory(
  editorDocumentSchema.parse({ version: 1, clipStartSec: 0, clipEndSec: 30, captionPreset: captionPresetSchema.parse({}), transcriptSlice: [], studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: [] }),
  [],
);
let revision = 0;
const apply = (action: Parameters<typeof applyUnifiedEditorAction>[1]) => {
  const next = applyUnifiedEditorAction(history, action);
  if (next !== history) revision += 1;
  history = next;
};
const edits = (): StudioEdits => history.doc.present.studioEdits;

const studio = {
  get studioEdits() {
    return edits();
  },
  setStudioEdits: (update: (prev: StudioEdits) => StudioEdits, coalesceKey?: string) => apply({ kind: "document", action: { type: "setStudioEdits", studioEdits: update(edits()) }, coalesceKey }),
  endCoalesce: () => apply({ kind: "endCoalesce" }),
  selectedMotionGraphicId: null as string | null,
  selectMotionGraphic: () => {},
  removeMotionGraphic: () => {},
  playbackClock: { getSnapshot: () => 3, subscribe: () => () => {} },
  compositeToBaseEdited: (t: number) => t,
  baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
  editedTimeMap: { editedDurationSec: 30 },
  clipInfo: { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } },
  upgradePrompts: { motionGraphics: null },
  seekTo: () => {},
  captionLayers: [],
  captionSceneCuts: [],
  getHistoryRevision: () => revision,
  aspectRatio: "9:16",
};
mock.module("./studio-shell", () => ({ useStudio: () => studio }));
mock.module("@/app/(app)/_components/upgrade", () => ({ useUpgrade: () => ({ openUpgrade: () => {}, currentTier: "creator", billingMode: "billing", canManageBilling: true }) }));
let loadedFonts: readonly unknown[] = [];
mock.module("@/app/(app)/brand-kit/_components/brand-fonts", () => ({ useLoadedBrandFonts: () => loadedFonts }));
// Captions over 66–78% of the frame and a rest box of centre ± 10%: placement moves the lower third up to 54.5%.
let release = () => {};
mock.module("./motion-graphic-scene", () => ({
  motionGraphicPrograms: { peek: () => null, load: async () => ({}) },
  motionGraphicRestBox: async (graphic: { centerY: number }, canvas: { width: number; height: number }) => ({ x1: 0, x2: canvas.width, y1: ((graphic.centerY - 10) / 100) * canvas.height, y2: ((graphic.centerY + 10) / 100) * canvas.height }),
  measureCaptionReach: () =>
    new Promise((resolve) => {
      release = () => resolve({ top: 66, bottom: 78 });
    }),
}));

let useMotionGraphicCommands: typeof import("./use-motion-graphic-commands").useMotionGraphicCommands;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root | null = null;
let commands: ReturnType<typeof useMotionGraphicCommands> | null = null;

function Probe() {
  commands = useMotionGraphicCommands();
  return null;
}

beforeAll(async () => {
  Object.assign(globalThis, { window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node, IS_REACT_ACT_ENVIRONMENT: true });
  ({ createRoot } = await import("react-dom/client"));
  ({ useMotionGraphicCommands } = await import("./use-motion-graphic-commands"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  history = createUnifiedEditorHistory(history.doc.past[0] ?? history.doc.present, []);
  revision = 0;
  studio.aspectRatio = "9:16";
  studio.clipInfo = { canUseMotionGraphics: true, renderFrameRate: { numerator: 30, denominator: 1 } };
  loadedFonts = [];
});

const rerender = () => act(async () => root!.render(<Probe />));

/** Mounts the hook, inserts the lower third, applies `change` (with a rerender) while its measurement waits, then lets it finish. */
async function insertThen(change: () => void) {
  const container = browser.document.createElement("div");
  browser.document.body.appendChild(container);
  root = createRoot(container as unknown as HTMLElement);
  await rerender();
  let outcome: ReturnType<NonNullable<typeof commands>["insert"]> | null = null;
  await act(async () => {
    outcome = commands!.insert(lowerThird.id);
  });
  const id = edits().motionGraphics.at(-1)!.id;
  change();
  await rerender();
  const steps = history.doc.past.length;
  const at = revision;
  await act(async () => {
    release();
    if (outcome && "placement" in outcome) await (outcome as { placement: Promise<void> }).placement;
  });
  return { graphic: edits().motionGraphics.find((candidate) => candidate.id === id)!, steps, at };
}

test("with nothing changed, the measured move lands in the insert's undo step", async () => {
  const { graphic, steps } = await insertThen(() => {});
  expect(graphic.centerY).toBeCloseTo(54.5, 1);
  expect(history.doc.past.length).toBe(steps);
  apply({ kind: "undo" });
  expect(edits().motionGraphics).toEqual([]);
});

test("a switch of the preview's aspect ratio while the measurement waits drops the move", async () => {
  const { graphic, steps, at } = await insertThen(() => {
    studio.aspectRatio = "1:1";
  });
  expect(graphic.centerY).toBe(lowerThird.defaults.centerY);
  expect(history.doc.past.length).toBe(steps);
  expect(revision).toBe(at);
});

test("brand fonts loading, or another frame grid, while the measurement waits drop the move", async () => {
  const fonts = await insertThen(() => {
    loadedFonts = [{ id: "upload", fingerprint: "f" }];
  });
  expect(fonts.graphic.centerY).toBe(lowerThird.defaults.centerY);
  await act(async () => root?.unmount());
  root = null;

  const grid = await insertThen(() => {
    studio.clipInfo = { canUseMotionGraphics: true, renderFrameRate: { numerator: 25, denominator: 1 } };
  });
  expect(grid.graphic.centerY).toBe(lowerThird.defaults.centerY);
});
