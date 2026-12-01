import { describe, expect, test } from "bun:test";
import { type Box, evaluatePiece, imagePieceProblem, type Measure, type Piece, pieceBounds, sceneBoundsOver, type ShapePiece } from "@narriflow/caption-scene";
import { captionFontFilePath, shapeCaptionRun } from "@narriflow/caption-fonts";
import {
  CAPTION_FONT_FACES,
  captionFontFace,
  cutGraphemes,
  type GraphicFieldSpec,
  type GraphicTemplateSpec,
  MOTION_GRAPHIC_FIELD_MAX_CHARS,
  motionGraphicFamilies,
  motionGraphicTemplateDurationSec,
  motionGraphicTemplates,
  findMotionGraphicFamily,
  motionGraphicScaleOf,
  parseGraphicNumber,
  resolveMotionGraphic,
  TEXT_LAYER_FONT_FAMILIES,
} from "@narriflow/validators";
import { buildMotionGraphic, MOTION_GRAPHIC_Z_BAND, type MotionGraphicBuildInput } from "./build";
import { GRAPHIC_BLUR_BUDGET, GRAPHIC_PIECE_BUDGET, graphicFace, imageOverdrawAt, imageSlotOf, isBlurred, translucentStackAt } from "./kit";
import { decorativePhases, HOLD_MOTION_MAX_PIECES, HOLD_MOTION_PERIOD_MS, holdCycles, withHoldMotion } from "./kit/hold-motion";
import { MOTION_GRAPHIC_PROGRAMS } from "./registry";

/**
 * The conformance suite (motion graphics spec 2.8): one table over the whole catalogue, so every
 * template a later wave adds is checked the moment its row lands. For every template × aspect ×
 * field set × duration: ≤ 150 pieces, unique prefixed ids, every piece inside the graphic's window,
 * z inside its band, painted bounds inside the canvas at every 60 fps instant, a rest box ≤ 960u
 * square (and inside its family's budget where families.md states one), deterministic builds, ≤ 2 blurred pieces, vendored faces only, images and every image
 * slot's pieces (`imageSlotOf`) topmost (also with every image slot uploaded: no piece painted over an image,
 * `imageOverdrawAt`, and image tracks only move, scale and fade), an
 * intro that starts hidden and an outro that ends hidden, and no stacked translucency at any 60 fps
 * instant (`translucentStackAt`, kit/stacking.ts, states the rule: per paint layer, shadows and blur
 * included, unless an opaque fill painted between covers the overlap). Every field and colour/font slot must change the output, also
 * for a text value that keeps the same initials (a name must be drawn, not only abbreviated). One pass repeats the bounds checks with real HarfBuzz measurement.
 * A template declaring `holdMotion: "decorative"` may move during its hold only as `kit/hold-motion.ts` allows
 * (`holdMotionViolations`); a Doodle without the declaration holds still. Every other template is unaffected.
 */

/** A deterministic stand-in for a renderer's measurement: 0.55 em per character (as caption-scene's tests). */
const fakeMeasure: Measure = (text, _face, sizePx, letterSpacingEm) => ({
  advance: [...text].length * (0.55 + letterSpacingEm) * sizePx - letterSpacingEm * sizePx,
  inkTop: -0.72 * sizePx,
  inkBottom: 0.2 * sizePx,
  ascent: 1.1 * sizePx,
  descent: 0.3 * sizePx,
});

/** HarfBuzz shaping of the requested face (no per-glyph fallback): the worker's widths for Latin text. */
const harfBuzzMeasure: Measure = (text, face, sizePx, letterSpacingEm) => {
  const font = captionFontFace(face);
  const run = shapeCaptionRun(captionFontFilePath(font.file), text);
  return {
    advance: run.advanceEm * sizePx + letterSpacingEm * sizePx * Math.max(0, run.clusters.length - 1),
    inkTop: -run.inkTopEm * sizePx,
    inkBottom: run.inkBottomEm * sizePx,
    ascent: font.ascent * sizePx,
    descent: font.descent * sizePx,
  };
};

const ASPECTS = [
  { name: "9:16", width: 1080, height: 1920 },
  { name: "1:1", width: 1080, height: 1080 },
  { name: "16:9", width: 1920, height: 1080 },
] as const;
const FIELD_SETS = ["default", "empty", "max", "intl"] as const;
type FieldSet = (typeof FIELD_SETS)[number];
const FROM_MS = 1234;
const EPS = 0.5;
const VENDORED = new Set<string>(CAPTION_FONT_FACES.map((face) => face.name));
/** Number field text that holds no valid number: each must resolve to the field's default. */
const INVALID_NUMBERS = ["abc", "1e999", "NaN", "--3", "5/5", "🔥", "Infinity", "4.8/5"] as const;
const INTL = ["مرحبا بكم جميعا في هذه القناة الرائعة", "这是一个关于剪辑的非常好的问题吗", "Big win 🔥🚀 👨‍👩‍👧‍👦 thanks"] as const;

/**
 * Rest-box budgets families.md states beyond the general 960u bound: identity lower thirds are at most
 * 840u wide and 320u tall (§19), and the small identity and action families placed at 68% Y at most
 * 480u tall, so their default placement fits square and landscape targets ("Catalog and program rules").
 */
const FAMILY_REST_BUDGET_U: Readonly<Record<string, { readonly width: number; readonly height: number }>> = {
  "identity-label": { width: 840, height: 320 },
  "action-button": { width: 960, height: 480 },
  "handle-tag": { width: 860, height: 480 },
  "social-actions": { width: 900, height: 480 },
  "award-badge": { width: 900, height: 480 },
};

const familyOf = (template: GraphicTemplateSpec) => findMotionGraphicFamily(template.family)!;
const imageFields = (template: GraphicTemplateSpec) => familyOf(template).fields.filter((field) => field.kind === "image");
/** An upload in every image slot of the template (distinct stand-in references). */
const uploads = (template: GraphicTemplateSpec) =>
  Object.fromEntries(imageFields(template).map((field, index) => [field.key, { kind: "visual_asset" as const, id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, fingerprint: "ab".repeat(32) }]));
const textFields = (template: GraphicTemplateSpec) => familyOf(template).fields.filter((field) => field.kind !== "image");
const maxOf = (field: GraphicFieldSpec) => field.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS;

function fieldValues(template: GraphicTemplateSpec, set: FieldSet): Record<string, string> {
  if (set === "default") return {};
  return Object.fromEntries(textFields(template).map((field, index) => {
    if (set === "empty") return [field.key, ""];
    if (set === "max") {
      if (field.kind === "number") return [field.key, "9".repeat(maxOf(field))];
      const filler = field.kind === "multiline" ? "Extraordinary editing tips\nfor every creator " : "Extraordinary editing tips for every creator ";
      return [field.key, cutGraphemes(filler.repeat(40), maxOf(field))];
    }
    if (field.kind === "number") return [field.key, cutGraphemes("١٢٣", maxOf(field))];
    return [field.key, cutGraphemes(INTL[index % INTL.length]!, maxOf(field))];
  }));
}

function placed(template: GraphicTemplateSpec, overrides: Partial<MotionGraphicBuildInput> = {}): MotionGraphicBuildInput {
  return {
    id: "g1",
    templateId: template.id,
    centerX: template.defaults.centerX,
    centerY: template.defaults.centerY,
    scale: template.defaults.scale ?? 1,
    fields: {},
    images: {},
    fonts: {},
    colours: {},
    ...overrides,
  };
}

function build(template: GraphicTemplateSpec, aspect: (typeof ASPECTS)[number], durationSec: number, overrides: Partial<MotionGraphicBuildInput> = {}, measure = fakeMeasure, zBase = 0) {
  return buildMotionGraphic(placed(template, overrides), { canvas: aspect, measure, fromMs: FROM_MS, toMs: FROM_MS + durationSec * 1000, zBase });
}

/** 60 fps instants across the window. */
function instants(fromMs: number, toMs: number): number[] {
  const times: number[] = [];
  for (let t = fromMs; t < toMs; t += 1000 / 60) times.push(t);
  times.push(toMs - 1);
  return times;
}

const inside = (box: Box, width: number, height: number) => box.x1 >= -EPS && box.y1 >= -EPS && box.x2 <= width + EPS && box.y2 <= height + EPS;
const hidden = (piece: Piece, t: number, measure: Measure) => {
  const pose = evaluatePiece(piece, t);
  const box = pieceBounds(piece, t, measure);
  // Faded out, cut away, or scaled to (almost) nothing.
  return !pose.visible || pose.o < 0.15 || box === null || (box.x2 - box.x1) * (box.y2 - box.y1) < 4;
};

/** Every keyframe time of a piece: its track's channels and its clip's. */
function keyTimes(piece: Piece): number[] {
  const channels = [...Object.values(piece.track), ...(piece.clip ? [piece.clip.x1, piece.clip.y1, piece.clip.x2, piece.clip.y2] : [])];
  return channels.flatMap((frames) => (frames ?? []).map((frame) => frame[0]));
}

/** Two poses paint the same (position, scale, turn, opacity, blur, colour and clip). */
function samePose(a: ReturnType<typeof evaluatePiece>, b: ReturnType<typeof evaluatePiece>): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) <= 1e-6;
  const clips = a.clip === null || b.clip === null ? a.clip === b.clip : near(a.clip.x1, b.clip.x1) && near(a.clip.y1, b.clip.y1) && near(a.clip.x2, b.clip.x2) && near(a.clip.y2, b.clip.y2);
  return (["x", "y", "sx", "sy", "rz", "rx", "ry", "skx", "o", "blur"] as const).every((key) => near(a[key], b[key])) && a.colour === b.colour && clips;
}

/**
 * The decorative hold motion rules (kit/hold-motion.ts) for one build on `[FROM_MS, toMs)` timed by `decorativePhases`:
 * keys inside the hold only within its n complete cycles, every cycle ending at the rest pose (the pose at introEnd), the
 * rest pose at every 60 fps instant from the last cycle to the outro, no text piece moving, and at most 12 moving pieces.
 * `declared` false (a Doodle without the declaration) allows no cycles: the whole hold is still.
 */
function holdMotionViolations(pieces: readonly Piece[], toMs: number, declared: boolean, where: string): string[] {
  const ph = decorativePhases(FROM_MS, toMs);
  const cycles = declared ? holdCycles(ph) : { startMs: ph.introEnd, count: 0, endMs: ph.introEnd };
  const out: string[] = [];
  const holdInstants = instants(ph.introEnd, ph.outroStart);
  let moving = 0;
  for (const piece of pieces) {
    const rest = evaluatePiece(piece, ph.introEnd);
    const late = keyTimes(piece).filter((t) => t > cycles.endMs + 1e-6 && t < ph.outroStart - 1e-6);
    if (late.length > 0) out.push(`${where}: ${piece.id} keys the hold after its ${cycles.count} complete cycle(s), at ${late.map((t) => Math.round(t - FROM_MS)).join(", ")} ms`);
    for (let k = 1; k <= cycles.count; k++) {
      if (!samePose(evaluatePiece(piece, cycles.startMs + k * HOLD_MOTION_PERIOD_MS), rest)) out.push(`${where}: ${piece.id} cycle ${k} does not end at the rest pose`);
    }
    const restless = holdInstants.find((t) => t >= cycles.endMs && !samePose(evaluatePiece(piece, t), rest));
    if (restless !== undefined) out.push(`${where}: ${piece.id} moves at ${Math.round(restless - FROM_MS)} ms, after its last hold cycle`);
    const moves = holdInstants.some((t) => t < cycles.endMs && !samePose(evaluatePiece(piece, t), rest));
    if (moves) moving++;
    if (moves && piece.kind === "text") out.push(`${where}: text ${piece.id} moves during the hold`);
  }
  if (moving > HOLD_MOTION_MAX_PIECES) out.push(`${where}: ${moving} pieces move during the hold, over ${HOLD_MOTION_MAX_PIECES}`);
  return out;
}

/** Every failed rule of one build, as readable strings (empty: conformant). */
function violations(template: GraphicTemplateSpec, aspect: (typeof ASPECTS)[number], durationSec: number, set: FieldSet, measure: Measure, withImages = false): string[] {
  const overrides = { fields: fieldValues(template, set), ...(withImages ? { images: uploads(template) } : {}) };
  const result = build(template, aspect, durationSec, overrides, measure);
  const where = `${template.id} ${aspect.name} ${set}${withImages ? " uploads" : ""} ${durationSec}s`;
  if (!result) return [`${where}: no build`];
  const toMs = FROM_MS + durationSec * 1000;
  const u = (Math.min(aspect.width, aspect.height) / 1080) * (template.defaults.scale ?? 1);
  const out: string[] = [];
  const { pieces, box } = result;
  if (pieces.length === 0) out.push(`${where}: no pieces`);
  if (pieces.length > GRAPHIC_PIECE_BUDGET) out.push(`${where}: ${pieces.length} pieces`);
  const ids = pieces.map((piece) => piece.id);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate) out.push(`${where}: duplicate id ${duplicate}`);
  for (const piece of pieces) {
    if (!piece.id.startsWith("mg:g1:")) out.push(`${where}: unprefixed id ${piece.id}`);
    if (!(piece.fromMs >= FROM_MS && piece.toMs <= toMs && piece.fromMs < piece.toMs)) out.push(`${where}: ${piece.id} window ${piece.fromMs}..${piece.toMs}`);
    if (!(piece.z >= 0 && piece.z < MOTION_GRAPHIC_Z_BAND)) out.push(`${where}: ${piece.id} z ${piece.z}`);
    if (piece.kind === "text" && (!VENDORED.has(piece.face) || piece.upload)) out.push(`${where}: ${piece.id} face ${piece.face}`);
  }
  const blurred = pieces.filter(isBlurred).length;
  if (blurred > GRAPHIC_BLUR_BUDGET) out.push(`${where}: ${blurred} blurred pieces`);
  // An image only moves, scales and fades (spec 2.6); topmost is checked per instant below.
  for (const piece of pieces) {
    const problem = piece.kind === "image" ? imagePieceProblem(piece) : null;
    if (problem) out.push(`${where}: ${problem}`);
  }
  if (withImages) {
    const drawn = new Set(pieces.flatMap((piece) => (piece.kind === "image" ? [piece.slot] : [])));
    const missing = imageFields(template).filter((field) => !drawn.has(field.key)).map((field) => field.key);
    if (missing.length > 0) out.push(`${where}: uploaded image slots draw no image: ${missing.join(", ")}`);
  }
  // Images draw above every vector piece of their graphic (spec 2.6).
  const isImage = (piece: Piece) => (piece as { kind: string }).kind === "image";
  const lowestImage = Math.min(...pieces.filter(isImage).map((piece) => piece.z));
  if (pieces.some((piece) => !isImage(piece) && piece.z > lowestImage)) out.push(`${where}: image not topmost`);
  // Every image slot is drawn through the slot API (its placeholder, or the uploaded image),
  // and its pieces sit above every other piece of the graphic, so an uploaded image lands on top.
  const imageKeys = new Set(familyOf(template).fields.filter((field) => field.kind === "image").map((field) => field.key));
  const slotPieces = pieces.filter((piece) => imageKeys.has(imageSlotOf(piece) ?? ""));
  for (const key of imageKeys) if (!slotPieces.some((piece) => imageSlotOf(piece) === key)) out.push(`${where}: image slot ${key} not drawn through the slot API`);
  const lowestSlot = Math.min(...slotPieces.map((piece) => piece.z));
  const coveringSlot = pieces.filter((piece) => !slotPieces.includes(piece) && piece.z >= lowestSlot);
  if (coveringSlot.length > 0) out.push(`${where}: image slot not topmost (z ${lowestSlot}): ${coveringSlot.map((piece) => `${piece.id} z ${piece.z}`).join(", ")}`);

  const painted = sceneBoundsOver(pieces, instants(FROM_MS, toMs), measure);
  if (!painted || !inside(painted, aspect.width, aspect.height)) out.push(`${where}: painted bounds ${JSON.stringify(painted)} leave the canvas`);
  if (!inside(box, aspect.width, aspect.height)) out.push(`${where}: rest box ${JSON.stringify(box)} leaves the canvas`);
  const bleeds = pieces.some((piece) => piece.bleed);
  if (!bleeds && (box.x2 - box.x1 > 960 * u + EPS || box.y2 - box.y1 > 960 * u + EPS)) out.push(`${where}: rest box ${(box.x2 - box.x1) / u}u x ${(box.y2 - box.y1) / u}u`);
  const budget = FAMILY_REST_BUDGET_U[template.family];
  if (budget && (box.x2 - box.x1 > budget.width * u + EPS || box.y2 - box.y1 > budget.height * u + EPS)) {
    out.push(`${where}: rest box ${((box.x2 - box.x1) / u).toFixed(1)}u x ${((box.y2 - box.y1) / u).toFixed(1)}u, over the family's ${budget.width}u x ${budget.height}u`);
  }
  if (box.x2 - box.x1 <= 0 || box.y2 - box.y1 <= 0) out.push(`${where}: empty rest box`);

  for (const t of instants(FROM_MS, toMs)) {
    const stacked = translucentStackAt(pieces, t, measure) ?? imageOverdrawAt(pieces, t, measure);
    if (stacked) {
      out.push(`${where}: at ${Math.round(t - FROM_MS)} ms, ${stacked}`);
      break;
    }
  }

  if (template.holdMotion === "decorative" || template.category === "doodles") out.push(...holdMotionViolations(pieces, toMs, template.holdMotion === "decorative", where));

  const entering = pieces.filter((piece) => !hidden(piece, FROM_MS, measure)).map((piece) => piece.id);
  if (entering.length > 0) out.push(`${where}: visible at the first instant: ${entering.join(", ")}`);
  const leaving = pieces.filter((piece) => !hidden(piece, toMs - 1, measure)).map((piece) => piece.id);
  if (leaving.length > 0) out.push(`${where}: visible at the last instant: ${leaving.join(", ")}`);
  return out;
}

/**
 * Values that must change a number field's output: one far outside any family's range, and one that
 * differs from the resolved default but parses inside it (half the default, or 1 for a zero default),
 * so a field a program clamps (a rating already at its maximum) still has to show its effect. Both
 * fit the field's `maxChars`: a longer value is invalid and resolves to the default.
 */
function numberProbes(text: string, maxChars = MOTION_GRAPHIC_FIELD_MAX_CHARS): string[] {
  const parsed = parseGraphicNumber(text);
  const value = parsed?.value ?? 0;
  const half = value !== 0 ? Math.round((value / 2) * 100) / 100 : 1;
  const affixed = (n: number) => `${parsed?.prefix ?? ""}${n}${parsed?.suffix ?? ""}`;
  // Probes a creator could type: a value longer than the field resolves to the default (an invalid number).
  const alternative = [...affixed(half)].length <= maxChars ? half : Math.round(half) !== value ? Math.round(half) : value + 1;
  return [maxChars >= 3 ? "987" : "9".repeat(maxChars), affixed(alternative)];
}

/**
 * The text, number, colour and font slots whose probe values leave `pieces` unchanged. A text field
 * must change for every probe (also one keeping its first grapheme: a name must be drawn, not only
 * abbreviated); a number field for at least one of `numberProbes`.
 */
function unchangedSlots(template: GraphicTemplateSpec, pieces: (overrides: Partial<MotionGraphicBuildInput>) => Piece[]): string[] {
  const base = pieces({});
  const family = familyOf(template);
  const unchanged: string[] = [];
  const same = (overrides: Partial<MotionGraphicBuildInput>) => Bun.deepEquals(pieces(overrides), base);
  for (const field of textFields(template)) {
    const resolved = template.defaults.fields?.[field.key] ?? field.default;
    if (field.kind === "number") {
      const probes = numberProbes(resolved, maxOf(field));
      if (probes.every((probe) => same({ fields: { [field.key]: probe } }))) unchanged.push(`field ${field.key} = ${probes.map((probe) => JSON.stringify(probe)).join(" or ")}`);
      continue;
    }
    // A different value, and one that keeps the first grapheme (same initials, same first letter).
    const first = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(resolved)][0]?.segment ?? "";
    for (const probe of ["Changed text", `${first}zqx`]) if (same({ fields: { [field.key]: probe } })) unchanged.push(`field ${field.key} = ${JSON.stringify(probe)}`);
  }
  // An upload in an image slot draws that slot's image piece.
  for (const field of imageFields(template)) {
    if (!pieces({ images: { [field.key]: uploads(template)[field.key]! } }).some((piece) => piece.kind === "image" && piece.slot === field.key)) unchanged.push(`image ${field.key}`);
  }
  for (const slot of family.colours) if (same({ colours: { [slot.key]: "#123456" } })) unchanged.push(`colour ${slot.key}`);
  for (const role of ["title", "body"] as const) {
    if (!family.fonts[role]) continue;
    const current = template.defaults.fonts?.[role] ?? family.fonts[role]!.default;
    const other = TEXT_LAYER_FONT_FAMILIES.find((name) => name !== current && (name === "Anton" || name === "Playfair Display"))!;
    if (same({ fonts: { [role]: other } })) unchanged.push(`font ${role}`);
  }
  return unchanged;
}

describe("the every-slot-changes-output probe", () => {
  test("a number field gets an in-range alternative to its default", () => {
    expect(numberProbes("5")).toEqual(["987", "2.5"]);
    expect(numberProbes("$1.2M")).toEqual(["987", "$0.6M"]);
    expect(numberProbes("0")).toEqual(["987", "1"]);
    // A value the field cannot hold is no probe: a two-character rank gets "99" and a whole alternative.
    expect(numberProbes("1", 2)).toEqual(["99", "2"]);
  });

  test("still catches a number or text field the program ignores", () => {
    const aspect = ASPECTS[0];
    const cases = [
      ["google-review-classic", "rating"],
      ["big-number-classic", "value"],
      ["google-review-classic", "name"],
    ] as const;
    for (const [id, key] of cases) {
      const template = motionGraphicTemplates.find((candidate) => candidate.id === id)!;
      const duration = motionGraphicTemplateDurationSec(template);
      // A build that drops the field's value: the program never sees it, as if it did nothing with it.
      const deaf = (overrides: Partial<MotionGraphicBuildInput>) => {
        const { [key]: _dropped, ...fields } = overrides.fields ?? {};
        return build(template, aspect, duration, { ...overrides, fields })!.pieces;
      };
      expect(unchangedSlots(template, deaf).some((slot) => slot.startsWith(`field ${key} `))).toBe(true);
    }
  });
});

describe("the decorative hold motion check", () => {
  const toMs = FROM_MS + 4000;
  const ph = decorativePhases(FROM_MS, toMs);
  const shape = (id: string, track: Piece["track"]): Piece => ({ kind: "shape", id, z: 0, fromMs: FROM_MS, toMs, track, path: [["M", 0, 0], ["L", 10, 0], ["L", 10, 10], ["Z"]], fill: { colour: "#FFFFFF" } });
  const rocking = (id: string) => withHoldMotion([shape(id, { x: [[FROM_MS, 100]], y: [[FROM_MS, 100]] }) as ShapePiece], { kind: "rock" }, ph)[0]!;

  test("passes the kit's motion and a still hold", () => {
    expect(holdMotionViolations([rocking("a"), shape("b", { x: [[FROM_MS, 5]] })], toMs, true, "t")).toEqual([]);
    expect(holdMotionViolations([shape("b", { x: [[FROM_MS, 5]] })], toMs, false, "t")).toEqual([]);
  });

  test("catches motion past the last cycle, a cycle off rest, moving text, too many movers, and any motion undeclared", () => {
    const { endMs } = holdCycles(ph);
    const late = shape("late", { rz: [[ph.introEnd, 0], [endMs + 100, 3], [endMs + 200, 0]] });
    expect(holdMotionViolations([late], toMs, true, "t").join("\n")).toContain("after its 2 complete cycle(s)");
    const offRest = shape("off", { y: [[ph.introEnd, 0], [ph.introEnd + HOLD_MOTION_PERIOD_MS, 4]] });
    expect(holdMotionViolations([offRest], toMs, true, "t").join("\n")).toContain("cycle 1 does not end at the rest pose");
    const text: Piece = { kind: "text", id: "word", z: 0, fromMs: FROM_MS, toMs, track: rocking("w").track, text: "Hi", face: graphicFace("Inter"), sizePx: 40, letterSpacingEm: 0, fill: "#FFFFFF", anchor: "baseline-center" };
    expect(holdMotionViolations([text], toMs, true, "t")).toEqual(["t: text word moves during the hold"]);
    expect(holdMotionViolations(Array.from({ length: 13 }, (_, index) => rocking(`p${index}`)), toMs, true, "t")).toEqual([`t: 13 pieces move during the hold, over ${HOLD_MOTION_MAX_PIECES}`]);
    expect(holdMotionViolations([rocking("a")], toMs, false, "t").length).toBeGreaterThan(0);
  });
});

describe("Motion Graphic registry", () => {
  test("every catalogue family has a program, and every program a catalogue family", () => {
    expect([...MOTION_GRAPHIC_PROGRAMS.keys()].sort()).toEqual(motionGraphicFamilies.map((family) => family.id).sort());
  });

  test("an unknown template or an empty window builds nothing", () => {
    const template = motionGraphicTemplates[0]!;
    expect(buildMotionGraphic(placed(template, { templateId: "removed-template" }), { canvas: ASPECTS[0], measure: fakeMeasure, fromMs: 0, toMs: 4000, zBase: 0 })).toBeNull();
    expect(buildMotionGraphic(placed(template), { canvas: ASPECTS[0], measure: fakeMeasure, fromMs: 4000, toMs: 4000, zBase: 0 })).toBeNull();
  });
});

describe.each(motionGraphicTemplates.map((template) => [template.id, template] as const))("conformance: %s", (_id, template) => {
  const durations = [1, motionGraphicTemplateDurationSec(template), 30];

  test.each(ASPECTS.map((aspect) => [aspect.name, aspect] as const))("%s: every field set and duration", (_name, aspect) => {
    const failures = FIELD_SETS.flatMap((set) => durations.flatMap((durationSec) => violations(template, aspect, durationSec, set, fakeMeasure)));
    expect(failures).toEqual([]);
  });

  test.skipIf(imageFields(template).length === 0).each(ASPECTS.map((aspect) => [aspect.name, aspect] as const))("%s: every image slot uploaded, every field set and duration", (_name, aspect) => {
    const failures = FIELD_SETS.flatMap((set) => durations.flatMap((durationSec) => violations(template, aspect, durationSec, set, fakeMeasure, true)));
    expect(failures).toEqual([]);
  });

  test("real HarfBuzz measurement: default and international fields on every aspect", () => {
    const failures = ASPECTS.flatMap((aspect) => (["default", "max", "intl"] as const).flatMap((set) => violations(template, aspect, motionGraphicTemplateDurationSec(template), set, harfBuzzMeasure)));
    expect(failures).toEqual([]);
  });

  test("two builds are deep-equal; z lifts into the graphic's band", () => {
    const aspect = ASPECTS[0];
    const duration = motionGraphicTemplateDurationSec(template);
    expect(build(template, aspect, duration)).toEqual(build(template, aspect, duration));
    const lifted = build(template, aspect, duration, {}, fakeMeasure, 2 * MOTION_GRAPHIC_Z_BAND)!;
    const base = build(template, aspect, duration)!;
    expect(lifted.pieces.map((piece) => piece.z)).toEqual(base.pieces.map((piece) => piece.z + 2 * MOTION_GRAPHIC_Z_BAND));
  });

  test("an invalid number builds exactly as its resolved default: geometry and readouts agree", () => {
    const aspect = ASPECTS[0];
    const duration = motionGraphicTemplateDurationSec(template);
    const pieces = (fields: Record<string, string>) => build(template, aspect, duration, { fields })!.pieces;
    const base = pieces({});
    const differs: string[] = [];
    for (const field of textFields(template).filter((candidate) => candidate.kind === "number")) {
      const resolved = template.defaults.fields?.[field.key] ?? field.default;
      // Also against a stored valid value, so the fallback is the default, not whatever was there before.
      if (Bun.deepEquals(pieces({ [field.key]: resolved }), base) === false) differs.push(`${field.key}: default`);
      // A rating field (`outOf`) reads `x/d` on its scale as x, so a fraction on its own scale is not invalid there.
      const scale = motionGraphicScaleOf(field, resolveMotionGraphic({ templateId: template.id, fields: {}, images: {}, fonts: {}, colours: {} })!.fields);
      const invalids = INVALID_NUMBERS.filter((invalid) => scale === undefined || !invalid.endsWith(`/${scale}`));
      for (const invalid of invalids) if (!Bun.deepEquals(pieces({ [field.key]: invalid }), base)) differs.push(`${field.key} = ${JSON.stringify(invalid)}`);
    }
    expect(differs).toEqual([]);
  });

  test("every field, colour slot and font slot changes the output", () => {
    const aspect = ASPECTS[0];
    const duration = motionGraphicTemplateDurationSec(template);
    expect(unchangedSlots(template, (overrides) => build(template, aspect, duration, overrides)!.pieces)).toEqual([]);
  });
});
