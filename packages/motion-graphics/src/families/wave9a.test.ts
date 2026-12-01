import { describe, expect, test } from "bun:test";
import { CAPTION_FALLBACK_FONTS, captionFallbackFontPath, captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import { type Measure, type Piece, pieceBounds } from "@narriflow/caption-scene";
import { captionFontFace, motionGraphicTemplates } from "@narriflow/validators";
import { buildMotionGraphic } from "../build";
import { contrastRatio, phases } from "../kit";
import { CONTEXT_RIBBON_TIMING } from "./context-ribbon";
import { DOCUMENT_EXCERPT_TIMING, markerFill, tornNotePath } from "./document-excerpt";
import { QUESTION_OPENER_TIMING } from "./question-opener";
import { SETUP_PAYOFF_TIMING } from "./setup-payoff";
import { SOURCE_CITATION_TIMING } from "./source-citation";
import { STUDY_FINDING_TIMING } from "./study-finding";

/**
 * Wave 9 builder A families (families-2.md §50–54, §57) — rules the conformance suite cannot state: every
 * track, clip and window holds still from the intro's end to the outro for sparse, long, right-to-left and
 * CJK copy (also at one second); each family's rest box stays inside its stated budget; the highlight
 * draws only where its phrase is found; and evidence copy never claims verification.
 */

const measure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});
const CANVAS = { width: 1080, height: 1920 };

const FAMILIES = {
  "question-opener": { timing: QUESTION_OPENER_TIMING, budget: { width: 860, height: 380 }, keys: ["eyebrow", "question", "asker"] },
  "setup-payoff": { timing: SETUP_PAYOFF_TIMING, budget: { width: 860, height: 420 }, keys: ["setup", "payoff", "tag"] },
  "context-ribbon": { timing: CONTEXT_RIBBON_TIMING, budget: { width: 760, height: 160 }, keys: ["label", "topic"] },
  "source-citation": { timing: SOURCE_CITATION_TIMING, budget: { width: 860, height: 420 }, keys: ["claim", "publisher", "date", "detail"] },
  "document-excerpt": { timing: DOCUMENT_EXCERPT_TIMING, budget: { width: 820, height: 640 }, keys: ["excerpt", "highlight", "source", "date"] },
  "study-finding": { timing: STUDY_FINDING_TIMING, budget: { width: 820, height: 560 }, keys: ["result", "finding", "sample", "source"] },
} as const;
type Family = keyof typeof FAMILIES;

const templatesOf = (family: Family) => motionGraphicTemplates.filter((template) => template.family === family);

function build(templateId: string, fields: Record<string, string> = {}, toMs = 5000) {
  const result = buildMotionGraphic({ id: "g", templateId, centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas: CANVAS, measure, fromMs: 0, toMs, zBase: 0 });
  if (!result) throw new Error(`no build for ${templateId}`);
  return result;
}
const pieces = (templateId: string, fields: Record<string, string> = {}, toMs = 5000): Piece[] => build(templateId, fields, toMs).pieces;
const local = (piece: Piece) => piece.id.slice("mg:g:".length);

const LONG = "Extraordinary editing tips for every creator who wants a sharper hook and a cleaner story arc today";
/** Every field blank, each one alone, defaults, the longest copy, right-to-left and CJK/emoji copy. */
function fieldSets(keys: readonly string[]): Record<string, string>[] {
  const blank = Object.fromEntries(keys.map((key) => [key, ""]));
  return [
    {},
    blank,
    ...keys.map((key) => ({ ...blank, [key]: key === "result" ? "62%" : "Changed text" })),
    Object.fromEntries(keys.map((key) => [key, LONG])),
    Object.fromEntries(keys.map((key) => [key, "مرحبا بكم جميعا في هذه القناة الرائعة"])),
    Object.fromEntries(keys.map((key) => [key, "这是一个关于剪辑的非常好的问题吗 🔥🚀"])),
  ];
}

describe("wave 9 titles and evidence families", () => {
  test("the templates of families-2.md, in order", () => {
    expect(Object.fromEntries((Object.keys(FAMILIES) as Family[]).map((family) => [family, templatesOf(family).map((template) => template.id)]))).toEqual({
      "question-opener": ["question-opener-q-tab", "question-opener-host-bubble", "question-opener-quote-rail", "question-opener-asked-card"],
      "setup-payoff": ["setup-payoff-arrow-drop", "setup-payoff-cover-wipe", "setup-payoff-strike-swap", "setup-payoff-split-pair"],
      "context-ribbon": ["context-ribbon-label-split", "context-ribbon-dot-pill", "context-ribbon-folded-tab"],
      "source-citation": ["source-citation-footnote-card", "source-citation-headline-clip", "source-citation-source-chip", "source-citation-quote-rail"],
      "document-excerpt": ["document-excerpt-marked-page", "document-excerpt-bracket-passage", "document-excerpt-torn-note"],
      "study-finding": ["study-finding-big-result", "study-finding-lab-card", "study-finding-bracket-stat"],
    });
  });

  test("every track, clip and window holds still from the intro's end to the outro (sparse, long, RTL, CJK; 1 s and default)", () => {
    const moving: string[] = [];
    for (const family of Object.keys(FAMILIES) as Family[]) {
      const spec = FAMILIES[family];
      for (const toMs of [1000, 4000]) {
        const ph = phases(0, toMs, spec.timing);
        const inHold = (t: number) => t > ph.introEnd + 1e-6 && t < ph.outroStart - 1e-6;
        for (const template of templatesOf(family)) {
          for (const fields of fieldSets(spec.keys)) {
            for (const piece of pieces(template.id, fields, toMs)) {
              const channels = [...Object.entries(piece.track), ...Object.entries(piece.clip ?? {}).filter(([key]) => key !== "radius" && key !== "inverse")];
              for (const [channel, frames] of channels) {
                for (const [t] of frames as readonly (readonly [number, unknown])[]) if (inHold(t)) moving.push(`${template.id} ${toMs}ms ${local(piece)} ${channel} @${t}`);
              }
              if (inHold(piece.fromMs) || inHold(piece.toMs)) moving.push(`${template.id} ${toMs}ms ${local(piece)} window`);
            }
          }
        }
      }
    }
    expect(moving).toEqual([]);
  });

  test("each family's rest box stays inside its stated budget (defaults, longest copy, RTL, CJK)", () => {
    const over: string[] = [];
    for (const family of Object.keys(FAMILIES) as Family[]) {
      const { budget, keys } = FAMILIES[family];
      for (const template of templatesOf(family)) {
        for (const fields of fieldSets(keys)) {
          const { box } = build(template.id, fields);
          const width = box.x2 - box.x1;
          const height = box.y2 - box.y1;
          if (width > budget.width + 0.5 || height > budget.height + 0.5) over.push(`${template.id} ${JSON.stringify(fields).slice(0, 40)}: ${Math.round(width)} × ${Math.round(height)}`);
        }
      }
    }
    expect(over).toEqual([]);
  });

  test("the highlight draws only where its phrase is found; the excerpt renders either way", () => {
    const marks = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).map(local).filter((id) => /^(marker|underline)\d|^highlight:/u.test(id));
    for (const template of templatesOf("document-excerpt")) {
      expect([template.id, marks(template.id, {}).length > 0]).toEqual([template.id, true]);
      expect([template.id, marks(template.id, { highlight: "nowhere in it" })]).toEqual([template.id, []]);
      expect([template.id, marks(template.id, { highlight: "" })]).toEqual([template.id, []]);
      expect([template.id, pieces(template.id, { highlight: "nowhere in it" }).some((piece) => local(piece).startsWith("excerpt:"))]).toEqual([template.id, true]);
      // A phrase across a line break gets one mark per line.
      expect([template.id, marks(template.id, { highlight: "first three seconds whether" }).length >= 1]).toEqual([template.id, true]);
    }
  });

  test("the marker keeps copy at 4.5:1 and leaves a readable accent alone", () => {
    for (const [accent, ink, panel] of [["#FDE047", "#1F2937", "#FFFDF7"], ["#9C2348", "#291719", "#FFE8DA"], ["#63E4EF", "#FFFFFF", "#122332"], ["#111111", "#111111", "#FFFFFF"]] as const) {
      expect(contrastRatio(ink, markerFill(accent, ink, panel))).toBeGreaterThanOrEqual(4.5 - 1e-9);
    }
    expect(markerFill("#FDE047", "#1F2937", "#FFFDF7")).toBe("#FDE047");
  });

  test("an empty optional slot collapses its own part; the rest stays", () => {
    const ids = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).map(local);
    const cases: [Family, string, string][] = [
      ["question-opener", "asker", "Host name"],
      ["setup-payoff", "tag", "Part 1"],
      ["study-finding", "sample", "1,200 short clips"],
    ];
    for (const [family, key, value] of cases) {
      for (const template of templatesOf(family)) {
        const without = ids(template.id, { [key]: "" });
        const withIt = ids(template.id, { [key]: value });
        expect([template.id, without.some((id) => id.startsWith(`${key}:`) || id === key)]).toEqual([template.id, false]);
        expect([template.id, withIt.some((id) => id.startsWith(`${key}:`) || id === key)]).toEqual([template.id, true]);
        expect([template.id, without.length > 0]).toEqual([template.id, true]);
      }
    }
    // A filled detail or date shows as copy in every sibling (some join it to the source line).
    const texts = (templateId: string, fields: Record<string, string>) => pieces(templateId, fields).flatMap((piece) => (piece.kind === "text" ? [piece.text] : []));
    for (const [family, key] of [["source-citation", "detail"], ["document-excerpt", "date"]] as const) {
      for (const template of templatesOf(family)) {
        expect([template.id, texts(template.id, { [key]: "Page 4" }).some((text) => text.toLowerCase().includes("page 4"))]).toEqual([template.id, true]);
        expect([template.id, texts(template.id, { [key]: "" }).some((text) => text.toLowerCase().includes("page 4"))]).toEqual([template.id, false]);
      }
    }
  });

  test("evidence copy never says it was verified", () => {
    for (const family of ["source-citation", "document-excerpt", "study-finding"] as const) {
      for (const template of templatesOf(family)) {
        const texts = pieces(template.id).flatMap((piece) => (piece.kind === "text" ? [piece.text.toLowerCase()] : []));
        expect([template.id, texts.filter((text) => /verif|fact.?check|confirmed/u.test(text))]).toEqual([template.id, []]);
      }
    }
  });

  test("the torn note is one outline: a tab when asked for, whole teeth along its bottom", () => {
    const withTab = tornNotePath(400, 200, 18, 30, 12, 120, 50, 14);
    const plain = tornNotePath(400, 200, 18, 30, 12, 0, 50, 14);
    expect(withTab.filter((command) => command[0] === "M")).toHaveLength(1);
    expect(plain.filter((command) => command[0] === "M")).toHaveLength(1);
    const ys = (path: typeof withTab) => path.flatMap((command) => (command[0] === "L" ? [command[2]] : []));
    expect(Math.min(...ys(withTab))).toBeCloseTo(-50, 6);
    expect(Math.max(...ys(plain))).toBeCloseTo(200, 6);
  });
});

/** HarfBuzz as the worker measures: Arabic runs in the Arabic fallback face, everything else in the requested face. */
const ARABIC_FACE = captionFallbackFontPath(CAPTION_FALLBACK_FONTS.find((font) => font.file === "NotoSansArabic-Regular.ttf")!);
const shaped: Measure = (text, face, sizePx, letterSpacingEm) => {
  const font = captionFontFace(face);
  const runs = (text.match(/[\u0600-\u06FF]+|[^\u0600-\u06FF]+/gu) ?? []).map((part) => shapeCaptionRun(/[\u0600-\u06FF]/u.test(part) ? ARABIC_FACE : captionFontFilePath(font.file), part));
  const clusters = runs.reduce((sum, run) => sum + run.clusters.length, 0);
  return {
    advance: runs.reduce((sum, run) => sum + run.advanceEm, 0) * sizePx + letterSpacingEm * sizePx * Math.max(0, clusters - 1),
    inkTop: -Math.max(0, ...runs.map((run) => run.inkTopEm)) * sizePx,
    inkBottom: Math.max(0, ...runs.map((run) => run.inkBottomEm)) * sizePx,
    ascent: font.ascent * sizePx,
    descent: font.descent * sizePx,
  };
};

describe("study-finding-big-result result clearance (real HarfBuzz measurement)", () => {
  const ARABIC_FINDING = "من المشاهدين شاهدوا حتى النهاية عندما سمى الخطاف المكافأة";
  test.each([
    ["a short Arabic result over the default finding", { result: "نصفهم" }],
    ["a short Arabic result over an Arabic finding", { result: "نصفهم", finding: ARABIC_FINDING, sample: "١٢٠٠ مقطع", source: "اختبار ٢٠٢٦" }],
    ["a short Arabic result with no finding, over the footer", { result: "نصفهم", finding: "" }],
    ["a Latin result with descenders", { result: "majority" }],
    ["the defaults", {}],
  ] as const)("%s keeps a positive gap below the result's painted ink, through its pop and the hold", (_name, fields) => {
    for (const canvas of [CANVAS, { width: 1080, height: 1080 }, { width: 1920, height: 1080 }]) {
      const u = Math.min(canvas.width, canvas.height) / 1080;
      for (const toMs of [1000, 4000]) {
        const ph = phases(0, toMs, STUDY_FINDING_TIMING);
        const built = buildMotionGraphic({ id: "g", templateId: "study-finding-big-result", centerX: 50, centerY: 50, scale: 1, fields, images: {}, fonts: {}, colours: {} }, { canvas, measure: shaped, fromMs: 0, toMs, zBase: 0 })!;
        const result = built.pieces.filter((piece) => local(piece).startsWith("result:"));
        const below = built.pieces.filter((piece) => /^(finding|divider|sample|source)/u.test(local(piece)));
        expect(result.length).toBeGreaterThan(0);
        let closest = Number.POSITIVE_INFINITY;
        // Every 60 fps frame from the first through the hold (the result pops while the finding fades in).
        for (let t = 0; t < ph.outroStart; t += 1000 / 60) {
          for (const piece of result) {
            const ink = pieceBounds(piece, t, shaped);
            if (!ink || ink.x2 - ink.x1 < 0.5) continue;
            for (const other of below) {
              const box = pieceBounds(other, t, shaped);
              if (box && box.x2 - box.x1 >= 0.5 && box.x1 < ink.x2 && ink.x1 < box.x2) closest = Math.min(closest, box.y1 - ink.y2);
            }
          }
        }
        expect([canvas.width, toMs, closest >= 10 * u]).toEqual([canvas.width, toMs, true]);
      }
    }
  });
});
