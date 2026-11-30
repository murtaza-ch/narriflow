import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import {
  MOTION_GRAPHIC_FIELD_MAX_CHARS,
  PLAN_CATALOG,
  type StudioEdits,
  type StudioMotionGraphic,
  captionPresetSchema,
  editorDocumentSchema,
  motionGraphicFamilies,
  motionGraphicTemplates,
  resolveMotionGraphic,
  studioEditsSchema,
  studioMotionGraphicSchema,
} from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { captionReachBand } from "../caption-reach";
import { applyUnifiedEditorAction, createUnifiedEditorHistory } from "../unified-editor-history";

type Setter = (update: (prev: StudioEdits) => StudioEdits, coalesceKey?: string) => void;

let fields: Record<string, unknown> = {};
mock.module("../studio-shell", () => ({ useStudio: () => fields }));
// A graphic's rest box, as the programs would build it: 20% of the frame tall about its centre. The caption reach is
// measured from the layers it is given (`caption-reach.test.ts` covers Scene Styles); the cuts it receives are logged.
let restBoxes = true;
const reachCalls: { cuts: unknown; fps: number }[] = [];
/** When set, the caption measurement waits for this promise (a slow scene build): the insert must not. */
let reachGate: Promise<void> | null = null;
mock.module("../motion-graphic-scene", () => ({
  measureCaptionReach: async (input: Parameters<typeof captionReachBand>[0]) => {
    reachCalls.push({ cuts: input.cuts, fps: input.fps });
    if (reachGate) await reachGate;
    return captionReachBand(input, { scene: () => null, block: () => null });
  },
  motionGraphicPrograms: { peek: () => null, load: async () => ({}) },
  motionGraphicRestBox: async (graphic: StudioMotionGraphic, canvas: { width: number; height: number }) =>
    restBoxes ? { x1: 0, x2: canvas.width, y1: ((graphic.centerY - 10) / 100) * canvas.height, y2: ((graphic.centerY + 10) / 100) * canvas.height } : null,
}));

const { useMotionGraphicCommands } = await import("../use-motion-graphic-commands");
const { GraphicsPanel, GraphicsLibrary } = await import("./graphics-panel");
const { showGraphicsPanelView } = await import("../graphics-panel-view");

const creatorPrompt = { tier: "creator" as const, headline: "Upgrade to use motion graphics", highlight: "Motion graphics" };

/**
 * The Studio as the commands see it: every document write goes through the real editor history
 * (`applyUnifiedEditorAction`, which refuses a document the schema rejects), and every write,
 * coalesce end and selection is logged. Its history revision advances whenever the history changes,
 * as the editing session's `getHistoryRevision` does.
 */
function studio(options: { graphics?: StudioMotionGraphic[]; selected?: string | null; canUseMotionGraphics?: boolean; playhead?: number; captionLayers?: unknown[] } = {}) {
  let history = createUnifiedEditorHistory(
    editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 30,
      captionPreset: captionPresetSchema.parse({}),
      transcriptSlice: [],
      studioEdits: { ...studioEditsSchema.parse({}), motionGraphics: options.graphics ?? [] },
      brollUrl: null,
      deletedRanges: [],
    }),
    [],
  );
  let revision = 0;
  const apply = (action: Parameters<typeof applyUnifiedEditorAction>[1]) => {
    const next = applyUnifiedEditorAction(history, action);
    if (next !== history) revision += 1;
    history = next;
  };
  const edits = (): StudioEdits => history.doc.present.studioEdits;
  const log: string[] = [];
  const setStudioEdits: Setter = (update, coalesceKey) => {
    apply({ kind: "document", action: { type: "setStudioEdits", studioEdits: update(edits()) }, coalesceKey });
    log.push(`edit:${coalesceKey ?? "-"}`);
  };
  fields = {
    get studioEdits() {
      return edits();
    },
    setStudioEdits,
    endCoalesce: () => {
      apply({ kind: "endCoalesce" });
      log.push("end");
    },
    selectedMotionGraphicId: options.selected ?? null,
    selectMotionGraphic: (id: string) => log.push(`select:${id}`),
    removeMotionGraphic: (id: string) => log.push(`remove:${id}`),
    playbackClock: { getSnapshot: () => options.playhead ?? 3, subscribe: () => () => undefined },
    compositeToBaseEdited: (time: number) => time,
    baseEditedRangeToComposite: (startSec: number, endSec: number) => [{ baseStartSec: startSec, baseEndSec: endSec, startSec, endSec }],
    editedTimeMap: { editedDurationSec: 30 },
    clipInfo: { canUseMotionGraphics: options.canUseMotionGraphics ?? true, renderFrameRate: { numerator: 30, denominator: 1 } },
    upgradePrompts: { motionGraphics: options.canUseMotionGraphics === false ? creatorPrompt : null },
    seekTo: (time: number) => log.push(`seek:${time}`),
    captionLayers: options.captionLayers ?? [],
    captionSceneCuts: [{ startSec: 20, endSec: 21 }],
    getHistoryRevision: () => revision,
    aspectRatio: "9:16",
  };
  let commands: ReturnType<typeof useMotionGraphicCommands> | null = null;
  function Probe() {
    commands = useMotionGraphicCommands();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  const undo = () => {
    apply({ kind: "undo" });
  };
  const redo = () => apply({ kind: "redo" });
  /** A timeline segment edit (a split): segment history, as the shell's `segments.replace`. */
  const splitSegments = () => apply({ kind: "segments", segments: [{ id: "s1", startSec: 0, endSec: 10 }, { id: "s2", startSec: 10, endSec: 30 }] as never });
  return { commands: commands!, log, edits, undo, redo, splitSegments, steps: () => history.doc.past.length, canRedo: () => history.doc.future.length > 0 };
}

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);
/** A display name as server-rendered HTML text ("Like & subscribe" → "Like &amp; subscribe"). */
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const template = motionGraphicTemplates[0]!;
/** Waits for an added graphic's placement (an outcome that added nothing has none). */
const settled = async (outcome: { kind: string; placement?: Promise<void> }) => {
  await outcome.placement;
};
const placed = (templateId: string, overrides: Partial<StudioMotionGraphic> = {}) => studioMotionGraphicSchema.parse({ id: "g1", templateId, startSec: 2, endSec: 6, ...overrides });

describe("Motion Graphic commands in the Studio", () => {
  test("a tile adds the template at the playhead and selects it", async () => {
    const { commands, log, edits } = studio({ playhead: 3 });
    const outcome = commands.insert(template.id);
    expect(outcome.kind).toBe("added");
    const [added] = edits().motionGraphics;
    expect(added).toMatchObject({ templateId: template.id, startSec: 3 });
    expect(log).toEqual([`edit:motion-graphic-insert-${added!.id}`, `select:${added!.id}`]);
    if (outcome.kind === "added") await outcome.placement;
  });

  test("without the plan feature a tile opens the upgrade and adds nothing", async () => {
    const { commands, log, edits } = studio({ canUseMotionGraphics: false });
    expect(commands.locked).toBe(true);
    expect(await commands.insert(template.id)).toEqual({ kind: "upgrade", prompt: creatorPrompt });
    expect(edits().motionGraphics).toEqual([]);
    expect(log).toEqual([]);
  });

  test("after a downgrade Duplicate adds nothing either, while existing graphics stay editable and deletable", async () => {
    const { commands, log, edits } = studio({ graphics: [placed(template.id)], selected: "g1", canUseMotionGraphics: false });
    expect(await commands.duplicate("g1")).toEqual({ kind: "upgrade", prompt: creatorPrompt });
    expect(edits().motionGraphics).toHaveLength(1);
    expect(log).toEqual([]);
    commands.update("g1", { hideCaptions: true });
    expect(edits().motionGraphics[0]!.hideCaptions).toBe(true);
    commands.remove("g1");
    expect(log).toEqual(["edit:-", "remove:g1"]);
  });

  test("a full clip adds nothing; an unknown template adds nothing", async () => {
    const full = Array.from({ length: 20 }, (_, index) => placed(template.id, { id: `g${index}` }));
    const { commands, edits } = studio({ graphics: full });
    expect((await commands.insert(template.id)).kind).toBe("full");
    expect(edits().motionGraphics).toHaveLength(20);
    expect((await studio().commands.insert("no-such-template")).kind).toBe("unavailable");
  });

  test("a new graphic is moved clear of the captions shown during its span and into the safe band; without a rest box it keeps its place", async () => {
    // Bold Pop cues at 72% for the whole clip on a 1920 px tall frame.
    const cue = { cueIndex: 0, activeRange: { startSec: 0, endSec: 30 }, anchor: { xPct: 50, yPct: 72 }, words: [{ text: "WATCH" }], language: "en", preset: captionPresetSchema.parse({}) };
    const lowerThird = motionGraphicTemplates.find((candidate) => candidate.defaults.centerY === 68)!;
    const over = studio({ captionLayers: [cue] });
    await settled(over.commands.insert(lowerThird.id));
    const moved = over.edits().motionGraphics[0]!;
    const band = captionReachBand({ layers: [cue as never], cuts: [], ranges: [{ startSec: 3, endSec: 7 }], canvas: { width: 1080, height: 1920 }, fps: 30 }, { scene: () => null, block: () => null })!;
    const captionTop = band.top;
    expect(reachCalls.at(-1)).toEqual({ cuts: [{ startSec: 20, endSec: 21 }], fps: 30 });
    // Its box (centre ± 10%) ends a 1.5% gap above the captions.
    expect(moved.centerY + 10).toBeCloseTo(captionTop - 1.5, 1);
    // Added at its default place, then moved in the same undo step.
    expect(over.log).toEqual([`edit:motion-graphic-insert-${moved.id}`, `select:${moved.id}`, `edit:motion-graphic-insert-${moved.id}`]);
    expect(over.steps()).toBe(1);

    // A duplicate later in the clip is placed again from the original's place; one at the same time is a plain copy.
    const again = studio({ graphics: [moved], captionLayers: [cue] });
    await settled(again.commands.duplicate(moved.id));
    const copy = again.edits().motionGraphics[1]!;
    expect(copy.startSec).toBe(moved.endSec);
    expect(copy.centerY).toBeCloseTo(moved.centerY, 1);

    // Without captions only the 9:16 safe band applies: the box (to 78%) rises to end at 72.5%.
    const clear = studio();
    await settled(clear.commands.insert(lowerThird.id));
    expect(clear.edits().motionGraphics[0]!.centerY).toBeCloseTo(72.5 - 10, 1);

    restBoxes = false;
    try {
      const unbuilt = studio({ captionLayers: [cue] });
      await settled(unbuilt.commands.insert(lowerThird.id));
      expect(unbuilt.edits().motionGraphics[0]!.centerY).toBe(lowerThird.defaults.centerY);
    } finally {
      restBoxes = true;
    }
  });

  test("an insert never waits for the caption measurement: in at once, then moved in the same undo step only if nothing else changed", async () => {
    const cue = { cueIndex: 0, activeRange: { startSec: 0, endSec: 30 }, anchor: { xPct: 50, yPct: 72 }, words: [{ text: "WATCH" }], language: "en", preset: captionPresetSchema.parse({}) };
    const lowerThird = motionGraphicTemplates.find((candidate) => candidate.defaults.centerY === 68)!;
    let release = () => {};
    reachGate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      const slow = studio({ captionLayers: [cue] });
      const outcome = slow.commands.insert(lowerThird.id);
      // Synchronously: added at the template's place and selected, one undo step, before any measurement settles.
      expect(slow.edits().motionGraphics[0]!.centerY).toBe(lowerThird.defaults.centerY);
      expect(slow.steps()).toBe(1);
      await Bun.sleep(5);
      expect(slow.edits().motionGraphics[0]!.centerY).toBe(lowerThird.defaults.centerY);
      release();
      await settled(outcome);
      expect(slow.edits().motionGraphics[0]!.centerY).toBeLessThan(lowerThird.defaults.centerY);
      expect(slow.steps()).toBe(1);
      slow.undo();
      expect(slow.edits().motionGraphics).toEqual([]);

      // Any other edit before the measurement settles drops the move: a field typed, a retime, a drag, an undo.
      const interrupted = async (edit: (commands: ReturnType<typeof studio>["commands"], id: string, harness: ReturnType<typeof studio>) => void) => {
        reachGate = new Promise((resolve) => {
          release = resolve;
        });
        const harness = studio({ captionLayers: [cue] });
        const pending = harness.commands.insert(lowerThird.id);
        const id = harness.edits().motionGraphics[0]!.id;
        edit(harness.commands, id, harness);
        const steps = harness.steps();
        release();
        await settled(pending);
        return { harness, steps, graphic: harness.edits().motionGraphics.find((candidate) => candidate.id === id) };
      };
      const typed = await interrupted((commands, id) => {
        commands.setField(id, "name", "Ada");
        commands.endCoalesce();
      });
      expect(typed.graphic!.centerY).toBe(lowerThird.defaults.centerY);
      expect(typed.harness.steps()).toBe(typed.steps);
      // Undo walks back the user's edit, then the insert: no stray automatic step between them.
      typed.harness.undo();
      expect(typed.harness.edits().motionGraphics[0]!.fields).toEqual({});
      typed.harness.undo();
      expect(typed.harness.edits().motionGraphics).toEqual([]);

      const retimed = await interrupted((commands, id) => commands.retime(id, { kind: "move", startSec: 15 }));
      expect(retimed.graphic).toMatchObject({ startSec: 15, centerY: lowerThird.defaults.centerY });
      expect(retimed.harness.steps()).toBe(retimed.steps);

      const undone = await interrupted((_commands, _id, harness) => harness.undo());
      expect(undone.graphic).toBeUndefined();
      expect(undone.harness.edits().motionGraphics).toEqual([]);

      // Undo then redo brings back the very document the insert left; the move still does not land, so undo removes the
      // insert in one step.
      const restored = await interrupted((_commands, _id, harness) => {
        harness.undo();
        harness.redo();
      });
      expect(restored.graphic!.centerY).toBe(lowerThird.defaults.centerY);
      expect(restored.harness.steps()).toBe(1);
      restored.harness.undo();
      expect(restored.harness.edits().motionGraphics).toEqual([]);

      // A field edit undone before the measurement settles keeps its redo.
      const redoable = await interrupted((commands, id, harness) => {
        commands.setField(id, "name", "Ada");
        commands.endCoalesce();
        harness.undo();
      });
      expect(redoable.graphic!.centerY).toBe(lowerThird.defaults.centerY);
      expect(redoable.harness.canRedo()).toBe(true);
      redoable.harness.redo();
      expect(redoable.harness.edits().motionGraphics[0]!.fields).toEqual({ name: "Ada" });

      // A gesture ending without a change (a field's blur) closes the insert's step: the move would be a step of its own.
      const ended = await interrupted((commands) => commands.endCoalesce());
      expect(ended.graphic!.centerY).toBe(lowerThird.defaults.centerY);
      expect(ended.harness.steps()).toBe(1);

      // A timeline segment edit in between.
      const split = await interrupted((_commands, _id, harness) => harness.splitSegments());
      expect(split.graphic!.centerY).toBe(lowerThird.defaults.centerY);
      expect(split.harness.steps()).toBe(1);

      // Moved by the user before the measurement settles: left where the user put it.
      reachGate = new Promise((resolve) => {
        release = resolve;
      });
      const dragged = studio({ captionLayers: [cue] });
      const draggedOutcome = dragged.commands.insert(lowerThird.id);
      const id = dragged.edits().motionGraphics[0]!.id;
      dragged.commands.update(id, { centerY: 30 }, "drag");
      release();
      await settled(draggedOutcome);
      expect(dragged.edits().motionGraphics[0]!.centerY).toBe(30);
    } finally {
      reachGate = null;
    }
  });

  test("a field edit burst is one coalesced step per field; a colour drag likewise; fonts are discrete", () => {
    const { commands, log, edits } = studio({ graphics: [placed(template.id)] });
    commands.setField("g1", "label", "a");
    commands.setField("g1", "label", "ab");
    commands.setColour("g1", "background", "#000000");
    commands.setFont("g1", "title", "Inter");
    expect(log).toEqual(["edit:motion-graphic-field-g1-label", "edit:motion-graphic-field-g1-label", "edit:motion-graphic-colour-g1-background", "edit:-"]);
    expect(edits().motionGraphics[0]).toMatchObject({ fields: { label: "ab" }, colours: { background: "#000000" }, fonts: { title: "Inter" } });
  });

  test("retime clamps to the clip and keeps 1 s; duplicate selects the copy after the original", async () => {
    const trimmed = studio({ graphics: [placed(template.id)] });
    trimmed.commands.retime("g1", { kind: "end", sec: 2.1 }, "trim");
    expect(trimmed.edits().motionGraphics[0]).toMatchObject({ startSec: 2, endSec: 3 });
    expect(trimmed.log).toEqual(["edit:motion-graphic-retime-trim-g1"]);

    const { commands, log, edits } = studio({ graphics: [placed(template.id)], playhead: 0 });
    const outcome = commands.duplicate("g1");
    const copy = edits().motionGraphics[1]!;
    expect(copy).toMatchObject({ startSec: 6, endSec: 10 });
    // The copy is off screen at the playhead: it seeks there.
    expect(log).toEqual([`edit:motion-graphic-insert-${copy.id}`, `select:${copy.id}`, "seek:6"]);
    if (outcome.kind === "added") await outcome.placement;
  });

  test("remove goes through the shell, which clears the selection", () => {
    const { commands, log } = studio({ graphics: [placed(template.id)], selected: "g1" });
    commands.remove("g1");
    expect(log).toEqual(["remove:g1"]);
  });
});

describe("Through the real editor history", () => {
  const family = (templateId: string) => motionGraphicFamilies.find((candidate) => candidate.id === motionGraphicTemplates.find((entry) => entry.id === templateId)!.family)!;
  // A long field of any catalogue family, and a short one, so the test holds whatever the catalogue holds.
  const textFields = motionGraphicTemplates.flatMap((entry) => family(entry.id).fields.filter((field) => field.kind !== "image").map((field) => ({ entry, field })));
  const longest = textFields.reduce((best, candidate) => ((candidate.field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS) > (best.field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS) ? candidate : best));
  const familyEmoji = "👨‍👩‍👧‍👦"; // one grapheme, 11 UTF-16 units
  const combining = "e\u0301"; // é as e + combining acute: one grapheme, 2 units

  test("a paste of joined emoji below the field's count is fitted, stored and reported, never refused", () => {
    const { entry, field } = longest;
    const max = field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS;
    const { commands, edits } = studio({ graphics: [placed(entry.id)] });
    const pasted = familyEmoji.repeat(Math.min(max, 72));
    const cut = commands.setField("g1", field.key, pasted);
    const stored = edits().motionGraphics[0]!.fields[field.key]!;
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.length).toBeLessThanOrEqual(MOTION_GRAPHIC_FIELD_MAX_CHARS);
    // Only whole emoji are kept.
    expect(stored.replaceAll(familyEmoji, "")).toBe("");
    expect(cut).toBe(pasted.length > MOTION_GRAPHIC_FIELD_MAX_CHARS);
  });

  test("combining sequences count as one character and are never split", () => {
    const { entry, field } = longest;
    const max = field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS;
    const { commands, edits } = studio({ graphics: [placed(entry.id)] });
    const cut = commands.setField("g1", field.key, combining.repeat(max + 5));
    const stored = edits().motionGraphics[0]!.fields[field.key]!;
    expect(cut).toBe(true);
    expect(stored.replaceAll(combining, "")).toBe("");
    expect(stored.length / combining.length).toBe(Math.min(max, Math.floor(MOTION_GRAPHIC_FIELD_MAX_CHARS / combining.length)));
  });

  test("text inside both limits is stored as typed", () => {
    const { entry, field } = longest;
    const { commands, edits } = studio({ graphics: [placed(entry.id)] });
    expect(commands.setField("g1", field.key, `Hi ${familyEmoji}${combining}`)).toBe(false);
    expect(edits().motionGraphics[0]!.fields[field.key]).toBe(`Hi ${familyEmoji}${combining}`);
  });

  test("a field's typing run is one undo step; the next run after blur is another", () => {
    const { entry, field } = longest;
    const { commands, edits, undo, steps } = studio({ graphics: [placed(entry.id)] });
    commands.setField("g1", field.key, "a");
    commands.setField("g1", field.key, "ab");
    commands.endCoalesce();
    commands.setField("g1", field.key, "abc");
    expect(steps()).toBe(2);
    undo();
    expect(edits().motionGraphics[0]!.fields[field.key]).toBe("ab");
  });

  test("two visits to the same colour slot, each ended by closing the picker, are two undo steps", () => {
    const entry = motionGraphicTemplates.find((candidate) => family(candidate.id).colours.length > 0)!;
    const slot = family(entry.id).colours[0]!.key;
    const { commands, edits, undo, steps } = studio({ graphics: [placed(entry.id)] });
    commands.setColour("g1", slot, "#111111");
    commands.setColour("g1", slot, "#222222");
    commands.endCoalesce(); // the picker closed
    commands.setColour("g1", slot, "#333333");
    commands.endCoalesce();
    expect(steps()).toBe(2);
    undo();
    expect(edits().motionGraphics[0]!.colours[slot]).toBe("#222222");
    undo();
    expect(edits().motionGraphics[0]!.colours[slot]).toBeUndefined();
  });
});

describe("Number fields keep what was typed", () => {
  const numberFields = motionGraphicTemplates.flatMap((entry) => {
    const family = motionGraphicFamilies.find((candidate) => candidate.id === entry.family)!;
    return family.fields.filter((field) => field.kind === "number").map((field) => ({ entry, field }));
  });
  const rating = numberFields.find(({ field }) => field.outOf !== undefined)!;
  const metric = numberFields.find(({ field }) => field.outOf === undefined && (field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS) < 17)!;
  const settings = () => {
    showGraphicsPanelView("settings");
    return render(<GraphicsPanel />);
  };
  const inputValue = (html: string, key: string) => new RegExp(`id="graphic-field-g1-${key}"[^>]*value="([^"]*)"|value="([^"]*)"[^>]*id="graphic-field-g1-${key}"`).exec(html)?.slice(1).find((value) => value !== undefined);

  test("a stored rating fraction shows as typed while the graphic draws its numerator", () => {
    const stored = `4.8/${rating.field.outOf}`;
    studio({ graphics: [placed(rating.entry.id, { fields: { [rating.field.key]: stored } })], selected: "g1" });
    const html = settings();
    expect(inputValue(html, rating.field.key)).toBe(stored);
    expect(html).not.toContain("the graphic shows the default");
    expect(resolveMotionGraphic(placed(rating.entry.id, { fields: { [rating.field.key]: stored } }))!.fields[rating.field.key]!.number?.value).toBe(4.8);
  });

  test("pasted prose in a rating is stored whole, shows the invalid hint, and draws the default", () => {
    const { commands, edits } = studio({ graphics: [placed(rating.entry.id)], selected: "g1" });
    expect(commands.setField("g1", rating.field.key, "Top 10 of 20")).toBe(false);
    expect(edits().motionGraphics[0]!.fields[rating.field.key]).toBe("Top 10 of 20");
    const html = settings();
    expect(inputValue(html, rating.field.key)).toBe("Top 10 of 20");
    expect(html).toContain("Not a number — the graphic shows the default");
    const drawn = resolveMotionGraphic(edits().motionGraphics[0]!)!.fields[rating.field.key];
    expect(drawn).toEqual(resolveMotionGraphic(placed(rating.entry.id))!.fields[rating.field.key]);
  });

  test("a 17-digit number is stored whole and shows the too-long hint; the graphic draws the default", () => {
    const { commands, edits } = studio({ graphics: [placed(metric.entry.id)], selected: "g1" });
    commands.setField("g1", metric.field.key, "12345678901234567");
    expect(edits().motionGraphics[0]!.fields[metric.field.key]).toBe("12345678901234567");
    const html = settings();
    expect(inputValue(html, metric.field.key)).toBe("12345678901234567");
    expect(html).toContain(`Too long (up to ${metric.field.maxChars} characters) — the graphic shows the default`);
    expect(resolveMotionGraphic(edits().motionGraphics[0]!)!.fields[metric.field.key]).toEqual(resolveMotionGraphic(placed(metric.entry.id))!.fields[metric.field.key]);
  });

  test("an explicit blank shows blank, not the default; an unset field shows the template default", () => {
    studio({ graphics: [placed(metric.entry.id, { fields: { [metric.field.key]: "" } })], selected: "g1" });
    expect(inputValue(settings(), metric.field.key)).toBe("");
    studio({ graphics: [placed(metric.entry.id)], selected: "g1" });
    expect(inputValue(settings(), metric.field.key)).toBe(metric.entry.defaults.fields?.[metric.field.key] ?? metric.field.default);
  });
});

describe("Graphics panel", () => {
  test("the library shows the search, the chips and every template", () => {
    studio();
    showGraphicsPanelView("library");
    const html = render(<GraphicsPanel />);
    expect(html).toContain("Search motion graphic templates");
    expect(html).toContain(">All<");
    for (const entry of motionGraphicTemplates) expect(html).toContain(`Add ${escapeHtml(entry.name)}`);
    expect(html).not.toContain(`needs ${PLAN_CATALOG.creator.name}`);
  });

  test("on a plan without graphics every tile shows the upgrade gem", () => {
    const html = render(<GraphicsLibrary commands={{ insert: () => ({ kind: "upgrade", prompt: creatorPrompt }), locked: true, upgradePrompt: creatorPrompt }} />);
    expect(html.split(`(needs ${PLAN_CATALOG.creator.name})`).length - 1).toBe(motionGraphicTemplates.length);
  });

  test("settings render every catalogue template's fields, fonts and colours from its descriptors", () => {
    for (const entry of motionGraphicTemplates) {
      const family = motionGraphicFamilies.find((candidate) => candidate.id === entry.family)!;
      studio({ graphics: [placed(entry.id)], selected: "g1" });
      showGraphicsPanelView("settings");
      const html = render(<GraphicsPanel />);
      expect(html).toContain("Hide captions");
      expect(html).toContain("When motion graphics are on screen");
      expect(html).toContain(`${escapeHtml(entry.name)} content`);
      for (const field of family.fields) {
        expect(html).toContain(`>${field.label}<`);
        if (field.kind === "multiline") expect(html).toContain(`id="graphic-field-g1-${field.key}"`);
        if (field.kind === "number") expect(html).toMatch(new RegExp(`inputMode="decimal"[^>]*id="graphic-field-g1-${field.key}"|id="graphic-field-g1-${field.key}"[^>]*inputMode="decimal"`));
        if (field.kind === "image") expect(html).toContain("Upload");
      }
      for (const slot of Object.values(family.fonts)) if (slot) expect(html).toContain(`${slot.label}:`);
      for (const slot of family.colours) expect(html).toContain(`${slot.label} color`);
    }
  });

  test("a stored value shows in its field; an unknown template offers Delete", () => {
    // A text field that holds the value whole (a number field resolves text that holds no number to its default).
    const typed = "Typed by me";
    const key = motionGraphicFamilies
      .find((family) => family.id === template.family)!
      .fields.find((field) => (field.kind === "text" || field.kind === "multiline") && (field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS) >= typed.length)!.key;
    studio({ graphics: [placed(template.id, { fields: { [key]: typed } })], selected: "g1" });
    showGraphicsPanelView("settings");
    expect(render(<GraphicsPanel />)).toContain('value="Typed by me"');

    studio({ graphics: [placed("removed-template")], selected: "g1" });
    showGraphicsPanelView("settings");
    const html = render(<GraphicsPanel />);
    expect(html).toContain("Template unavailable");
    expect(html).toContain("Delete");
  });

  test("with nothing selected the settings view falls back to the library", () => {
    studio({ graphics: [placed(template.id)], selected: null });
    showGraphicsPanelView("settings");
    expect(render(<GraphicsPanel />)).toContain("Search motion graphic templates");
  });
});
