import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { CAPTION_FONTS_DIRECTORY } from "@narriflow/caption-fonts";
import { type ClipCompositionPlan, insertedSceneRanges, planClipComposition } from "@narriflow/composition-plan";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { renderAssRaw } from "../scripts/caption-scene-probe";
import { SceneMeasurer } from "./caption-scene-ass";
import {
  bindCompositionPlanAudioInputs,
  compileClipCompositionCommand,
  compileCompositionPlanAudioSchedule,
  compileCompositionPlanCaptions,
  compileCompositionPlanVisualLayers,
} from "./composition-ffmpeg-adapter";
import { planScenario, scenarioProbe } from "./composition-dub-fixture";
import { compileCompositionPlanMotionGraphics } from "./motion-graphic-ass";

/** Motion Graphic burn-in (motion-graphics spec 2.5): the writer, its stage, and a real libass frame. */

const hasLibass = spawnSync("ffmpeg", ["-hide_banner", "-filters"], { encoding: "utf8" }).stdout?.includes(" ass ") ?? false;
const TEMPLATE = "big-number-classic";
const WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].map((word, index) => ({ word, startSec: index, endSec: index + 1, confidence: 1 }));

type GraphicInput = { id: string; startSec: number; endSec: number; hideCaptions?: boolean };

let sceneIds = 0;
const scene = (anchorSec: number, durationSec: number) => ({
  schemaVersion: 1,
  id: `5f1c2a40-0b7e-4c55-9d21-${String(++sceneIds).padStart(12, "0")}`,
  anchorSec,
  durationSec,
  content: { kind: "color", color: "#000000" },
  motion: { entrance: "none", exit: "none" },
  templateSnapshot: null,
});

function plan(input: {
  graphics?: readonly GraphicInput[];
  captions?: Record<string, unknown> | false;
  text?: boolean;
  logo?: boolean;
  scenes?: readonly ReturnType<typeof scene>[];
}): ClipCompositionPlan {
  const result = planClipComposition({
    document: editorDocumentSchema.parse({
      version: 1,
      clipStartSec: 0,
      clipEndSec: 10,
      deletedRanges: [],
      brollUrl: null,
      captionPreset: captionPresetSchema.parse(input.captions === false || input.captions === undefined ? { visible: false } : input.captions),
      transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 0, endSec: 10, text: WORDS.map((w) => w.word).join(" "), confidence: 1, words: WORDS }],
      studioEdits: studioEditsSchema.parse({
        framing: { mode: "center" },
        textLayers: input.text ? [{ id: "hook", text: "Hook", startSec: 1, endSec: 4 }] : [],
        motionGraphics: (input.graphics ?? []).map((graphic) => ({ templateId: TEMPLATE, ...graphic })),
      }),
      sceneBlocks: input.scenes ?? [],
    }),
    captionLanguage: "en",
    source: { identity: "source:motion-graphic-ass", kind: "video", width: 1920, height: 1080 },
    evidence: { automaticLayout: { state: "missing" } },
    assets: {
      backgroundImage: { state: "missing" },
      music: {},
      ...(input.logo ? { logo: { state: "available", ref: "logo:brand", settings: { enabled: true, position: "top-right", opacity: 80, scalePct: 12 } } } : {}),
    },
    capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 1080, height: 1920 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

/** Every Dialogue event's window as libass reads it: whole ms from the script's centiseconds. */
function dialogueWindows(ass: string): { startMs: number; endMs: number }[] {
  const time = (value: string) => {
    const [h, m, s] = value.split(":");
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  };
  return [...ass.matchAll(/^Dialogue: \d+,([^,]+),([^,]+),/gm)].map((match) => ({ startMs: time(match[1]!), endMs: time(match[2]!) }));
}

/** The frames of an n/d grid that an event shows: the ass filter asks libass for trunc(pts × 1000) ms. */
function framesShown(window: { startMs: number; endMs: number }, n: number, d: number): number[] {
  const libassMs = (k: number) => Math.trunc(k * (d / n) * 1000);
  const frames: number[] = [];
  for (let k = Math.max(0, Math.floor((window.startMs / 1000) * (n / d)) - 1); libassMs(k) < window.endMs; k++) if (libassMs(k) >= window.startMs) frames.push(k);
  return frames;
}

describe("the motion graphic stage", () => {
  const assets = { textAssPath: "/work/text.ass", motionAssPath: "/work/graphics.ass", subtitlePath: "/work/captions.ass", logoInputIndex: 1 };
  const compile = (p: ClipCompositionPlan, extra: Record<string, unknown> = assets) =>
    compileCompositionPlanVisualLayers({ plan: p, targetId: "vertical", inputLabel: "[base]", outputLabel: "[out]", ...extra }).filterParts;

  test("text (30) → motion graphics (35) → captions (40) → logo, one stage for every graphic", () => {
    const p = plan({ text: true, captions: {}, logo: true, graphics: [{ id: "a", startSec: 0.5, endSec: 3 }, { id: "b", startSec: 2, endSec: 6 }, { id: "c", startSec: 7, endSec: 9 }] });
    const layers = p.targets[0]!.visualLayers.map((layer) => `${layer.kind}:${layer.zIndex}`);
    expect(layers.filter((layer) => layer.startsWith("motion_graphic"))).toEqual(["motion_graphic:35", "motion_graphic:35", "motion_graphic:35"]);
    const parts = compile(p);
    const at = (needle: string) => parts.findIndex((part) => part.includes(needle));
    expect(parts.filter((part) => part.includes("graphics.ass"))).toEqual([
      `[composition_visual_0]ass='/work/graphics.ass':fontsdir='${CAPTION_FONTS_DIRECTORY.replace(/:/g, "\\:")}'[composition_visual_1]`,
    ]);
    expect(at("text.ass")).toBeLessThan(at("graphics.ass"));
    expect(at("graphics.ass")).toBeLessThan(at("captions.ass"));
    expect(at("captions.ass")).toBeLessThan(at("overlay=W-w"));
  });

  test("no graphics: no stage, and no script", () => {
    const p = plan({ text: true, logo: true });
    expect(compile(p).some((part) => part.includes("graphics.ass"))).toBe(false);
    expect(compileCompositionPlanMotionGraphics(p, "vertical").ass).toBe("");
  });

  test("a planned graphic without its script fails instead of burning nothing", () => {
    const p = plan({ graphics: [{ id: "a", startSec: 1, endSec: 3 }] });
    expect(() => compile(p, {})).toThrow("clip_composition_motion_graphic_asset_missing");
  });

  test("many graphics are one script, later graphics drawn over earlier ones", () => {
    const p = plan({ graphics: [{ id: "a", startSec: 1, endSec: 5 }, { id: "b", startSec: 2, endSec: 6 }] });
    const track = compileCompositionPlanMotionGraphics(p, "vertical");
    expect(track.omitted).toEqual([]);
    expect(track.ass.match(/\[Events\]/g)).toHaveLength(1);
    const layers = [...track.ass.matchAll(/^Dialogue: (\d+),/gm)].map((match) => Number(match[1]));
    // Events are in paint order: the layer never falls, and the second graphic's band is above the first's.
    expect(layers).toEqual([...layers].sort((a, b) => a - b));
    expect(Math.min(...layers.slice(layers.length - 5))).toBeGreaterThan(Math.max(...layers.slice(0, 5)));
  });
});

describe("every render path", () => {
  test("the single, B-roll and audiogram builders all burn the graphics script", () => {
    const graphic = plan({ graphics: [{ id: "g", startSec: 1, endSec: 3 }] }).targets[0]!.visualLayers.find((layer) => layer.kind === "motion_graphic")!;
    for (const builder of ["single", "broll", "audiogram"] as const) {
      const scenario = planScenario({ builder });
      // The scenario's own plan with the graphic in its z place.
      const withGraphic: ClipCompositionPlan = {
        ...scenario,
        targets: scenario.targets.map((target) => ({ ...target, visualLayers: [...target.visualLayers, graphic].sort((a, b) => a.zIndex - b.zIndex) })),
      };
      const args = compileClipCompositionCommand({
        sourcePath: "/tmp/source.mp4", outputPath: "/tmp/output.mp4", startSec: 0, endSec: 6, source: scenarioProbe({ builder }), plan: withGraphic, targetId: "variant-1",
        audio: bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(withGraphic), {}),
        encoder: { preset: "veryfast", crf: "21" },
        assets: { subtitlePath: null, motionAssPath: "/work/graphics.ass", ...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) },
      });
      expect({ builder, burned: args[args.indexOf("-filter_complex") + 1]!.includes("ass='/work/graphics.ass'") }).toEqual({ builder, burned: true });
    }
  });
});

describe("timing", () => {
  const RATES = [[30000, 1001], [24000, 1001], [60000, 1001], [25, 1], [30, 1]] as const;

  test("every frame an event shows lies inside the graphic's window, at NTSC and integer rates", () => {
    const window = { startSec: 1.209, endSec: 3.7 };
    const p = plan({ graphics: [{ id: "g", ...window }] });
    for (const [n, d] of RATES) {
      const track = compileCompositionPlanMotionGraphics(p, "vertical", undefined, { numerator: n, denominator: d });
      const inside = (k: number) => k * (d / n) >= window.startSec - 1e-9 && k * (d / n) < window.endSec - 1e-9;
      const shown = new Set(dialogueWindows(track.ass).flatMap((event) => framesShown(event, n, d)));
      expect(shown.size).toBeGreaterThan(0);
      const outside = [...shown].filter((k) => !inside(k));
      expect({ rate: [n, d], outside }).toEqual({ rate: [n, d], outside: [] });
      // The card is on screen through the hold up to the last frame inside the window.
      const last = Math.ceil((window.endSec * n) / d) - 1;
      expect({ rate: [n, d], last: shown.has(last) }).toEqual({ rate: [n, d], last: true });
    }
  });

  test("a graphic spanning an inserted scene draws nothing inside it, and resumes after it", () => {
    const p = plan({ graphics: [{ id: "g", startSec: 1, endSec: 5 }], scenes: [scene(2, 2)] });
    const target = p.targets[0]!;
    expect(insertedSceneRanges(target)).toEqual([{ startSec: 2, endSec: 4 }]);
    const graphics = target.visualLayers.filter((layer) => layer.kind === "motion_graphic");
    expect(graphics.map((layer) => layer.activeRange)).toEqual([{ startSec: 1, endSec: 7 }]);
    const events = dialogueWindows(compileCompositionPlanMotionGraphics(p, "vertical").ass);
    const shown = new Set(events.flatMap((event) => framesShown(event, 30, 1)));
    // Frames 60..119 are the scene (2–4 s); the graphic shows before it and again after it.
    expect([...shown].filter((k) => k >= 60 && k < 120)).toEqual([]);
    expect([...shown].some((k) => k < 60)).toBe(true);
    expect([...shown].some((k) => k >= 120 && k < 210)).toBe(true);
    expect([...shown].every((k) => k >= 30 && k < 210)).toBe(true);
  });

  test("Scene Style captions are cut at hidden-caption ranges too: no exit tail paints inside one", () => {
    const hidden = { startSec: 2.5, endSec: 6.5 };
    const p = plan({ captions: { scene: "reveal" }, graphics: [{ id: "g", ...hidden, hideCaptions: true }] });
    const track = compileCompositionPlanCaptions(p, "vertical", undefined, undefined, 30);
    const events = dialogueWindows(track.ass);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) expect(event.endMs <= hidden.startSec * 1000 || event.startMs >= hidden.endSec * 1000 - 10).toBe(true);
    expect(events.some((event) => event.startMs >= hidden.endSec * 1000 - 10)).toBe(true);
  });
});

describe.skipIf(!hasLibass)("against real libass", () => {
  test("big-number-classic at the hold: a white card and its black badge where the program put them, dark ink on the card", () => {
    const canvas = { width: 1080, height: 1920 };
    const p = plan({ graphics: [{ id: "g", startSec: 0, endSec: 4 }] });
    const track = compileCompositionPlanMotionGraphics(p, "vertical");
    expect(track.omitted).toEqual([]);
    // Mid grey, so the white card, the black badge and the dark text all stand out from it.
    const frame = renderAssRaw({ ass: track.ass, ...canvas, tMs: 2000, background: "0x808080" });
    const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
    const graphic = p.targets[0]!.visualLayers.find((layer) => layer.kind === "motion_graphic")!;
    const { box } = buildMotionGraphic(graphic.value, { canvas, measure: measurer.measure, fromMs: 0, toMs: 4000, zBase: 0 })!;
    const pixel = (x: number, y: number) => {
      const at = (Math.round(y) * frame.width + Math.round(x)) * 3;
      return [frame.data[at]!, frame.data[at + 1]!, frame.data[at + 2]!];
    };
    const centreY = (box.y1 + box.y2) / 2;
    // Card colour (#FFFFFF) left of the number, in the card's vertical middle.
    for (const channel of pixel(box.x1 + 40, centreY + 40)) expect(channel).toBeGreaterThan(235);
    // The badge (#111111) on the card's upper-right corner: mostly black, under its white text.
    let badge = 0;
    for (let y = Math.ceil(box.y1); y < box.y1 + 70; y++) for (let x = Math.ceil(box.x2 - 170); x < box.x2; x++) if (Math.max(...pixel(x, y)) < 40) badge++;
    expect(badge).toBeGreaterThan(5000);
    // Ink of the count and label (#171717) inside the card.
    let dark = 0;
    for (let y = Math.ceil(box.y1 + 80); y < box.y2 - 20; y++) for (let x = Math.ceil(box.x1 + 20); x < box.x2 - 40; x++) if (Math.max(...pixel(x, y)) < 60) dark++;
    expect(dark).toBeGreaterThan(5000);
    // Strong ink (far from the grey) sits on the rest box; the soft shadow only darkens the grey a little.
    const ink = { x1: canvas.width, y1: canvas.height, x2: 0, y2: 0 };
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      const [r] = pixel(x, y);
      if (Math.abs(r! - 128) > 64) { ink.x1 = Math.min(ink.x1, x); ink.y1 = Math.min(ink.y1, y); ink.x2 = Math.max(ink.x2, x + 1); ink.y2 = Math.max(ink.y2, y + 1); }
    }
    // Within 2 px: antialiasing at the tilted badge's corner.
    for (const edge of ["x1", "y1", "x2", "y2"] as const) expect({ edge, off: Math.abs(ink[edge] - box[edge]) < 2 }).toEqual({ edge, off: true });
    // The canvas away from the card stays grey.
    for (const channel of pixel(40, 200)) expect(Math.abs(channel - 128)).toBeLessThan(6);
  }, 30_000);
});
