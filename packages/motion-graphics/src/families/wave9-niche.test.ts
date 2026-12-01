import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { phases } from "../kit";
import { BEFORE_AFTER_TIMING } from "./before-after-exhibit";
import { EXERCISE_SET_TIMING } from "./exercise-set";
import { INGREDIENT_MEASURE_TIMING } from "./ingredient-measure";
import { KEY_COMBO_PRESS_TIMING, KEY_COMBO_TIMING } from "./key-combo";
import { MENU_PATH_TIMING } from "./menu-path";
import { SOURCE_INSET_TIMING } from "./source-inset";

/**
 * Rules of the wave 9 builder D families (families-2.md §55, §56, §65–§68) the conformance suite
 * cannot state: every track, clip and window holds still from the intro's end to the outro for
 * sparse field sets and a one-second graphic; blank slots collapse while the rest stays; an amount
 * without a name reads "Item N"; the readout is "sets × reps" or whichever is typed; the last menu
 * step carries the accent.
 */

const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
const CANVAS = { width: 1080, height: 1920 };
const FAMILIES = ["source-inset", "before-after-exhibit", "key-combo", "menu-path", "ingredient-measure", "exercise-set"] as const;
const UPLOAD = { kind: "visual_asset" as const, id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };
/** Each family's phase timing (the press sequence has its own longer intro). */
const TIMING: Readonly<Record<(typeof FAMILIES)[number], { readonly introMs: number; readonly outroMs: number }>> = {
  "source-inset": SOURCE_INSET_TIMING,
  "before-after-exhibit": BEFORE_AFTER_TIMING,
  "key-combo": KEY_COMBO_TIMING,
  "menu-path": MENU_PATH_TIMING,
  "ingredient-measure": INGREDIENT_MEASURE_TIMING,
  "exercise-set": EXERCISE_SET_TIMING,
};
const timingOf = (family: (typeof FAMILIES)[number], templateId: string) => (templateId === "key-combo-press-sequence" ? KEY_COMBO_PRESS_TIMING : TIMING[family]);

function pieces(templateId: string, fields: Record<string, string> = {}, toMs = 5000, images: Record<string, typeof UPLOAD> = {}): Piece[] {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result.pieces;
}

const local = (piece: Piece) => piece.id.slice("mg:g:".length);
const ids = (templateId: string, fields: Record<string, string> = {}) => pieces(templateId, fields).map(local);
const texts = (templateId: string, fields: Record<string, string> = {}) => pieces(templateId, fields).flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
const templatesOf = (family: string) => motionGraphicTemplates.filter((template) => template.family === family);

/** Sparse and stress field sets of one family: all blank, each field alone, gaps, long, RTL, CJK/emoji. */
function fieldSets(family: string): Record<string, string>[] {
  const keys = templatesOf(family).length > 0 ? Object.keys(sampleFields[family as keyof typeof sampleFields]) : [];
  const blank = Object.fromEntries(keys.map((key) => [key, ""]));
  return [
    {},
    blank,
    ...keys.map((key) => ({ ...blank, [key]: sampleFields[family as keyof typeof sampleFields][key]! })),
    Object.fromEntries(keys.map((key, index) => [key, index % 2 === 0 ? sampleFields[family as keyof typeof sampleFields][key]! : ""])),
    Object.fromEntries(keys.map((key) => [key, "Extraordinary editing tips for every creator".slice(0, 8)])),
    Object.fromEntries(keys.map((key) => [key, "مرحبا بكم"])),
    Object.fromEntries(keys.map((key) => [key, "这是一个 🔥🚀"])),
  ];
}

const sampleFields = {
  "source-inset": { note: "Look at the drop", credit: "Source: report" },
  "before-after-exhibit": { beforeLabel: "Before", afterLabel: "After", verdict: "Twice the views" },
  "key-combo": { key1: "Ctrl", key2: "Shift", key3: "P", key4: "Tab", action: "Open the palette" },
  "menu-path": { item1: "Settings", item2: "Privacy", item3: "Downloads", item4: "Export", hint: "Top right" },
  "ingredient-measure": { title: "You'll need", item1: "Flour", qty1: "200 g", item2: "Butter", qty2: "100 g", item3: "Sugar", qty3: "2 tbsp", item4: "Salt", qty4: "1 tsp" },
  "exercise-set": { exercise: "Goblet squat", sets: "3", reps: "12", load: "per side", cue: "Chest up" },
} as const satisfies Record<(typeof FAMILIES)[number], Record<string, string>>;

describe("wave 9 builder D families", () => {
  test("the eighteen templates of families-2.md, three per family", () => {
    for (const family of FAMILIES) expect([family, templatesOf(family).length]).toEqual([family, 3]);
  });

  test("every track, clip and window holds still from the intro's end to the outro, sparse fields and one second included", () => {
    for (const family of FAMILIES) {
      for (const toMs of [1000, 5000]) {
        for (const template of templatesOf(family)) {
          const ph = phases(0, toMs, timingOf(family, template.id));
          const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
          const images = template.family === "source-inset" ? [{}, { image: UPLOAD }] : template.family === "before-after-exhibit" ? [{}, { beforeImage: UPLOAD, afterImage: UPLOAD }] : [{}];
          for (const fields of fieldSets(family)) {
            for (const upload of images) {
              for (const piece of pieces(template.id, fields, toMs, upload)) {
                const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
                for (const [channel, frames] of channels) {
                  expect((frames as readonly (readonly [number, unknown])[]).filter(([t]) => inHold(t)).map(([t]) => `${template.id} ${toMs}ms ${piece.id} ${channel} @${t}`)).toEqual([]);
                }
                expect([template.id, piece.id, inHold(piece.fromMs) || inHold(piece.toMs)]).toEqual([template.id, piece.id, false]);
              }
            }
          }
        }
      }
    }
  });

  test("with nothing typed, every template still draws", () => {
    for (const family of FAMILIES) {
      const blank = Object.fromEntries(Object.keys(sampleFields[family]).map((key) => [key, ""]));
      for (const template of templatesOf(family)) expect([template.id, pieces(template.id, blank).length > 0]).toEqual([template.id, true]);
    }
  });

  test("key-combo: blank keys collapse, one key has no plus, and the keys keep their order", () => {
    for (const template of templatesOf("key-combo")) {
      expect(texts(template.id).slice(0, 3)).toEqual(["Ctrl", "Shift", "P"]);
      expect(texts(template.id, { key1: "", key2: "Alt", key3: "", key4: "F4" }).slice(0, 2)).toEqual(["Alt", "F4"]);
      expect(ids(template.id, { key2: "", key3: "" }).some((id) => id.startsWith("plus"))).toBe(false);
      expect(ids(template.id).filter((id) => /^plus:\d+$/u.test(id))).toHaveLength(2);
    }
    // The press sequence flashes one outline per key, inside the intro.
    expect(ids("key-combo-press-sequence").filter((id) => id.startsWith("ring:"))).toHaveLength(3);
  });

  test("menu-path: blank steps collapse, numbers count shown steps, the last step is the accent one", () => {
    expect(texts("menu-path-numbered", { item2: "" })).toEqual(expect.arrayContaining(["1", "2", "Settings", "Downloads"]));
    expect(texts("menu-path-numbered", { item2: "" })).not.toContain("3");
    for (const template of templatesOf("menu-path")) {
      const built = pieces(template.id);
      const accent = template.defaults.colours!.accent!;
      const accented = built.filter((piece) => piece.kind === "shape" && piece.fill?.colour === accent).map(local);
      if (template.id === "menu-path-breadcrumb") expect(accented).toEqual(["chip:2"]);
      if (template.id === "menu-path-cascade") expect(accented).toEqual(["selection"]);
      // Without a hint nothing hint-shaped draws; with one it shows.
      expect(ids(template.id).some((id) => id.startsWith("hint"))).toBe(false);
      expect(texts(template.id, { hint: "Top right" })).toContain("Top right");
    }
  });

  test("ingredient-measure: amounts stay on their row; an amount without a name reads Item N", () => {
    for (const template of templatesOf("ingredient-measure")) {
      const shown = texts(template.id, { item2: "", qty2: "50 ml" });
      expect(shown).toEqual(expect.arrayContaining(["Item 2", "50 ml", "Flour", "200 g"]));
      // A name without an amount stays a name; a fully blank row collapses.
      expect(texts(template.id, { qty1: "" })).toContain("Flour");
      expect(ids(template.id, { item3: "", qty3: "" }).some((id) => /:2$/u.test(id) && (id.startsWith("name") || id.startsWith("qty")))).toBe(false);
    }
  });

  test("exercise-set: the readout is sets × reps, or whichever is typed", () => {
    expect(texts("exercise-set-sets-badge")).toContain("3 × 12");
    expect(texts("exercise-set-sets-badge", { sets: "" })).toContain("12");
    expect(texts("exercise-set-cue-strip", { reps: "" })).toContain("3");
    expect(texts("exercise-set-cue-strip", { sets: "", reps: "" }).some((text) => text.includes("×"))).toBe(false);
    expect(texts("exercise-set-coach-board", { reps: "" })).toEqual(expect.arrayContaining(["Sets", "Load"]));
    expect(texts("exercise-set-coach-board", { reps: "" })).not.toContain("Reps");
  });

  test("image families: uploads draw cover-fit image pieces above everything; no text sits on a window", () => {
    const cases = [
      ...templatesOf("source-inset").map((template) => ({ id: template.id, images: { image: UPLOAD } })),
      ...templatesOf("before-after-exhibit").map((template) => ({ id: template.id, images: { beforeImage: UPLOAD, afterImage: UPLOAD } })),
    ];
    for (const { id, images } of cases) {
      const built = pieces(id, {}, 5000, images);
      const windows = built.filter((piece) => piece.kind === "image");
      expect([id, windows.length]).toEqual([id, Object.keys(images).length]);
      const hold = 2500;
      for (const window of windows) {
        if (window.kind !== "image") continue;
        const x = window.track.x?.at(-1)?.[1] ?? 0;
        const y = window.track.y?.at(-1)?.[1] ?? 0;
        const box = { x1: x - window.width / 2, y1: y - window.height / 2, x2: x + window.width / 2, y2: y + window.height / 2 };
        for (const piece of built) {
          if (piece.kind !== "text" || piece.fromMs > hold || piece.toMs <= hold) continue;
          const px = piece.track.x?.at(-1)?.[1] ?? 0;
          const py = piece.track.y?.at(-1)?.[1] ?? 0;
          const inside = px > box.x1 && px < box.x2 && py > box.y1 && py < box.y2;
          expect([id, piece.id, inside]).toEqual([id, piece.id, false]);
        }
      }
    }
  });
});
