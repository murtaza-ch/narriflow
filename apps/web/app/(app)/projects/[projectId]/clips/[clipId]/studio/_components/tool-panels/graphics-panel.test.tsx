import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { createApiRuntime } from "@narriflow/api-client/core";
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
// Image fields (avatars, photos) read the shared API runtime. No Workspace is selected, so a slot renders but never uploads.
const apiRuntime = createApiRuntime({ baseUrl: "https://api.test", getToken: async () => null });
mock.module("../../../../../../../../_components/api-provider", () => ({
  useApiRuntime: () => apiRuntime,
  useWorkspaceScope: () => null,
}));
// A graphic's rest box, as the loaded programs would build it: 20% of the frame tall about its centre (`restBoxes` off:
// the programs have not loaded). The caption reach is measured from the layers it is given (`caption-reach.test.ts`
// covers Scene Styles; `captionsMeasurable` off: no preview build yet); the cuts it receives are logged. Both readers are
// synchronous, as the real ones are.
let restBoxes = true;
let captionsMeasurable = true;
const reachCalls: { cuts: unknown; fps: number }[] = [];
mock.module("../motion-graphic-scene", () => ({
  captionReachNow: (input: Parameters<typeof captionReachBand>[0]) => {
    reachCalls.push({ cuts: input.cuts, fps: input.fps });
    return captionsMeasurable ? captionReachBand(input, { scene: () => null, block: () => null }) : null;
  },
  // Programs loaded but no hold computed: a paused selection seeks to the graphic's first visible frame at once (the
  // settled hold, and the wait for the programs, have their own suite in `motion-graphic-hold.test.ts`).
  motionGraphicPrograms: { peek: () => ({}), load: async () => ({}) },
  motionGraphicHoldNow: () => null,
  motionGraphicRestBoxNow: (graphic: StudioMotionGraphic, canvas: { width: number; height: number }) =>
    restBoxes ? { x1: 0, x2: canvas.width, y1: ((graphic.centerY - 10) / 100) * canvas.height, y2: ((graphic.centerY + 10) / 100) * canvas.height } : null,
}));

const { useMotionGraphicCommands } = await import("../use-motion-graphic-commands");
const { GraphicsPanel, GraphicsLibrary } = await import("./graphics-panel");
const { showGraphicsPanelView } = await import("../graphics-panel-view");

const proUploadsPrompt = { tier: "pro" as const, headline: "Upgrade to use uploads", highlight: "Uploads" };
const creatorPrompt = { tier: "creator" as const, headline: "Upgrade to use motion graphics", highlight: "Motion graphics" };

/**
 * The Studio as the commands see it: every document write goes through the real editor history
 * (`applyUnifiedEditorAction`, which refuses a document the schema rejects), and every write,
 * coalesce end and selection is logged.
 */
function studio(options: { graphics?: StudioMotionGraphic[]; selected?: string | null; canUseMotionGraphics?: boolean; playhead?: number; captionLayers?: unknown[]; uploadsLocked?: boolean; visualAssets?: unknown[] } = {}) {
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
  const apply = (action: Parameters<typeof applyUnifiedEditorAction>[1]) => {
    history = applyUnifiedEditorAction(history, action);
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
    upgradePrompts: { motionGraphics: options.canUseMotionGraphics === false ? creatorPrompt : null, uploads: options.uploadsLocked ? proUploadsPrompt : null },
    visualAssets: options.visualAssets ?? [],
    seekTo: (time: number) => log.push(`seek:${time}`),
    captionLayers: options.captionLayers ?? [],
    captionSceneCuts: [{ startSec: 20, endSec: 21 }],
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
const placed = (templateId: string, overrides: Partial<StudioMotionGraphic> = {}) => studioMotionGraphicSchema.parse({ id: "g1", templateId, startSec: 2, endSec: 6, ...overrides });

describe("Motion Graphic commands in the Studio", () => {
  test("a tile adds the template at the playhead and selects it", () => {
    const { commands, log, edits } = studio({ playhead: 3 });
    const outcome = commands.insert(template.id);
    expect(outcome.kind).toBe("added");
    const [added] = edits().motionGraphics;
    expect(added).toMatchObject({ templateId: template.id, startSec: 3 });
    expect(log).toEqual(["edit:-", `select:${added!.id}`]);
  });

  test("without the plan feature a tile opens the upgrade and adds nothing", async () => {
    const { commands, log, edits } = studio({ canUseMotionGraphics: false });
    expect(commands.locked).toBe(true);
    expect(await commands.insert(template.id)).toEqual({ kind: "upgrade", prompt: creatorPrompt });
    expect(edits().motionGraphics).toEqual([]);
    expect(log).toEqual([]);
  });

  test("Duplicate of a graphic holding an uploaded image opens the uploads upgrade on a plan without uploads", async () => {
    const asset = { kind: "visual_asset" as const, id: "11111111-1111-4111-8111-111111111111", fingerprint: "a".repeat(64) };
    const holding = placed(template.id, { images: { photo: asset } });
    const library = (provenance: string) => [{ id: asset.id, provenance }];
    const locked = studio({ graphics: [holding], selected: "g1", uploadsLocked: true, visualAssets: library("uploaded") });
    expect(await locked.commands.duplicate("g1")).toEqual({ kind: "upgrade", prompt: proUploadsPrompt });
    expect(locked.edits().motionGraphics).toHaveLength(1);
    // A generated image, or a plan with uploads, copies as before.
    const generated = studio({ graphics: [holding], selected: "g1", uploadsLocked: true, visualAssets: library("generated") });
    expect((await generated.commands.duplicate("g1")).kind).toBe("added");
    const allowed = studio({ graphics: [holding], selected: "g1", visualAssets: library("uploaded") });
    expect((await allowed.commands.duplicate("g1")).kind).toBe("added");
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

  test("an insert is placed clear of the captions in its one write: one undo step, nothing pending", () => {
    // Bold Pop cues at 72% for the whole clip on a 1920 px tall frame.
    const cue = { cueIndex: 0, activeRange: { startSec: 0, endSec: 30 }, anchor: { xPct: 50, yPct: 72 }, words: [{ text: "WATCH" }], language: "en", preset: captionPresetSchema.parse({}) };
    const lowerThird = motionGraphicTemplates.find((candidate) => candidate.defaults.centerY === 68)!;
    const over = studio({ captionLayers: [cue] });
    const outcome = over.commands.insert(lowerThird.id);
    // A plain outcome, no promise: everything happened inside the call.
    expect(outcome).toEqual({ kind: "added", id: over.edits().motionGraphics[0]!.id });
    const moved = over.edits().motionGraphics[0]!;
    const band = captionReachBand({ layers: [cue as never], cuts: [], ranges: [{ startSec: 3, endSec: 7 }], canvas: { width: 1080, height: 1920 }, fps: 30 }, { scene: () => null, block: () => null })!;
    expect(reachCalls.at(-1)).toEqual({ cuts: [{ startSec: 20, endSec: 21 }], fps: 30 });
    // Its box (centre ± 10%) ends a 1.5% gap above the captions.
    expect(moved.centerY + 10).toBeCloseTo(band.top - 1.5, 1);
    expect(over.log).toEqual(["edit:-", `select:${moved.id}`]);
    expect(over.steps()).toBe(1);
    over.undo();
    expect(over.edits().motionGraphics).toEqual([]);

    // A duplicate later in the clip is placed the same way, from the original's place, in its one write.
    const again = studio({ graphics: [moved], captionLayers: [cue] });
    again.commands.duplicate(moved.id);
    const copy = again.edits().motionGraphics[1]!;
    expect(copy.startSec).toBe(moved.endSec);
    expect(copy.centerY).toBeCloseTo(moved.centerY, 1);
    expect(again.steps()).toBe(1);

    // Without captions only the 9:16 safe band applies: the box (to 78%) rises to end at 72.5%.
    const clear = studio();
    clear.commands.insert(lowerThird.id);
    expect(clear.edits().motionGraphics[0]!.centerY).toBeCloseTo(72.5 - 10, 1);
  });

  test("with the captions or the rest box not measurable at that instant, the template's place is kept inside the safe band", () => {
    const cue = { cueIndex: 0, activeRange: { startSec: 0, endSec: 30 }, anchor: { xPct: 50, yPct: 72 }, words: [{ text: "WATCH" }], language: "en", preset: captionPresetSchema.parse({}) };
    const lowerThird = motionGraphicTemplates.find((candidate) => candidate.defaults.centerY === 68)!;
    try {
      // No preview build of the captions yet: the box is only kept in the safe band (it ends at 72.5%).
      captionsMeasurable = false;
      const unbuilt = studio({ captionLayers: [cue] });
      unbuilt.commands.insert(lowerThird.id);
      expect(unbuilt.edits().motionGraphics[0]!.centerY).toBeCloseTo(72.5 - 10, 1);
      // The programs not loaded either: no box, so the template's centre, already inside the band, stays.
      restBoxes = false;
      const unloaded = studio({ captionLayers: [cue] });
      unloaded.commands.insert(lowerThird.id);
      expect(unloaded.edits().motionGraphics[0]!.centerY).toBe(lowerThird.defaults.centerY);
      expect(unloaded.steps()).toBe(1);
    } finally {
      captionsMeasurable = true;
      restBoxes = true;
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
    commands.duplicate("g1");
    const copy = edits().motionGraphics[1]!;
    expect(copy).toMatchObject({ startSec: 6, endSec: 10 });
    // The copy is off screen at the playhead: it seeks there.
    expect(log).toEqual(["edit:-", `select:${copy.id}`, "seek:6"]);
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
  const rating = numberFields.find(({ field }) => typeof field.outOf === "number")!;
  /** A rating whose scale is its family's editable maximum (`outOf: { field }`). */
  const scaled = numberFields.find(({ field }) => field.outOf !== undefined && typeof field.outOf !== "number")!;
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

  test("a rating out of the graphic's maximum: x/d on that maximum draws x, another scale shows the hint", () => {
    const maximumKey = (scaled.field.outOf as { field: string }).field;
    const at = (fields: Record<string, string>) => {
      studio({ graphics: [placed(scaled.entry.id, { fields })], selected: "g1" });
      return settings();
    };
    expect(at({ [scaled.field.key]: "6/10", [maximumKey]: "10" })).not.toContain("the graphic shows the default");
    expect(resolveMotionGraphic(placed(scaled.entry.id, { fields: { [scaled.field.key]: "6/10", [maximumKey]: "10" } }))!.fields[scaled.field.key]!.number?.value).toBe(6);
    expect(at({ [scaled.field.key]: "4/5", [maximumKey]: "10" })).toContain("Not a number — the graphic shows the default");
    // Narrowing the maximum after typing the rating re-judges it.
    expect(at({ [scaled.field.key]: "6/10", [maximumKey]: "5" })).toContain("Not a number — the graphic shows the default");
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
      // A text-free family (most Doodles) has no content section to show.
      if (family.fields.length > 0) expect(html).toContain(`${escapeHtml(entry.name)} content`);
      else expect(html).not.toContain(`${escapeHtml(entry.name)} content`);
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
