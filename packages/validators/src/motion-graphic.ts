import { z } from "zod";
import { MOTION_GRAPHIC_CATALOG } from "./motion-graphic-catalog";
import { type MotionGraphicPaletteId, paletteColours } from "./motion-graphic-palettes";
import { TEXT_LAYER_FONTS, type TextLayerFontFamily } from "./text-layer";
import { visualAssetReferenceSchema, type VisualAssetReference } from "./timed-edits";

/**
 * Motion Graphics (`studioEdits.motionGraphics`): animated, editable overlay templates placed on a
 * stretch of a clip's edited timeline (ADR 0025). This module is the data side: the catalogue
 * (families, templates, their field, colour and font slots), the stored shape, and
 * `resolveMotionGraphic`, which turns a stored graphic into what a family program reads. The
 * programs themselves live in `@narriflow/motion-graphics`.
 *
 * A stored graphic must keep parsing whatever happens to its template: the schema checks shape and
 * bounds only, and every template-dependent rule (unknown keys, defaults, lengths, numbers, fonts,
 * colours) belongs to `resolveMotionGraphic`.
 */

/** Library categories in chip order (the panel's chips and search read `label`). Adding one is one line here. */
export const MOTION_GRAPHIC_CATEGORIES = [
  { id: "data", label: "Data" },
  { id: "social", label: "Social" },
  { id: "promo", label: "Promo" },
  { id: "text", label: "Text" },
  { id: "proof", label: "Evidence" },
  { id: "titles", label: "Titles" },
  { id: "steps", label: "Steps" },
  { id: "diagrams", label: "Diagrams" },
  { id: "callouts", label: "Callouts" },
  { id: "doodles", label: "Doodles" },
] as const;

export type MotionGraphicCategory = (typeof MOTION_GRAPHIC_CATEGORIES)[number]["id"];

export const MOTION_GRAPHIC_FIELD_KINDS = ["text", "multiline", "number", "image"] as const;
export type GraphicFieldKind = (typeof MOTION_GRAPHIC_FIELD_KINDS)[number];

export const MOTION_GRAPHIC_IMAGE_SHAPES = ["circle", "rounded", "landscape", "portrait"] as const;
export type GraphicImageShape = (typeof MOTION_GRAPHIC_IMAGE_SHAPES)[number];

export const MOTION_GRAPHIC_FONT_ROLES = ["title", "body"] as const;
export type GraphicFontRole = (typeof MOTION_GRAPHIC_FONT_ROLES)[number];

/** Shortest a graphic may last, in seconds. Commands and the trim rebase keep it; the schema does not. */
export const MOTION_GRAPHIC_MIN_SEC = 1;

/** Longest a stored field value may be, and the cut for a field without its own `maxChars`. */
export const MOTION_GRAPHIC_FIELD_MAX_CHARS = 500;

/** One editable content field of a family. `maxChars` counts graphemes (an emoji is one). */
export interface GraphicFieldSpec {
  readonly key: string;
  readonly label: string;
  readonly kind: GraphicFieldKind;
  readonly maxChars?: number;
  /** The family's default text; `""` for image fields. */
  readonly default: string;
  readonly placeholder?: string;
  /** How an image field is masked; image fields only. */
  readonly imageShape?: GraphicImageShape;
  /**
   * Number fields only: the scale a rating is out of, fixed (e.g. 5 stars) or the resolved value of
   * another number field of the family (its editable maximum; see `motionGraphicScaleOf`). A whole-field
   * fraction `x / d` (decimals, optional spaces) then reads as `x` when `d` is that scale and
   * `0 <= x <= d`; any other fraction is invalid, never converted. A named field must not itself name one.
   */
  readonly outOf?: number | { readonly field: string };
}

export interface GraphicColourSlot {
  readonly key: string;
  readonly label: string;
  readonly default: `#${string}`;
}

export interface GraphicFontSlot {
  readonly label: string;
  readonly default: TextLayerFontFamily;
}

/** One parametric program's data: its fields, font and colour slots, and default duration. */
export interface GraphicFamilySpec {
  readonly id: string;
  readonly fields: readonly GraphicFieldSpec[];
  readonly fonts: { readonly title?: GraphicFontSlot; readonly body?: GraphicFontSlot };
  readonly colours: readonly GraphicColourSlot[];
  readonly defaultDurationSec: number;
}

/**
 * One catalogue row: a family drawn as one of its variants, with its own defaults. `id` is an opaque,
 * append-only kebab slug (`ids.snapshot.json` guards it), never derived from `name`. `variant` is
 * stored explicitly and equals `id`: it selects the layout and motion branch inside the family program.
 * `centerX`/`centerY` place it (percent of the canvas) when it is added.
 */
export interface GraphicTemplateSpec {
  readonly id: string;
  readonly family: string;
  readonly variant: string;
  readonly name: string;
  readonly category: MotionGraphicCategory;
  readonly keywords: readonly string[];
  /**
   * `"decorative"`: the template may move during its reading hold, with the bounded rock, bob or twinkle
   * of `@narriflow/motion-graphics`' `kit/hold-motion.ts` (at most three neutral-to-neutral cycles, then
   * still). Only text-free, non-instructional Doodles declare it; every other template holds still. The
   * conformance suite checks the declared ones against those limits.
   */
  readonly holdMotion?: "decorative";
  /**
   * The row's default palette (`MOTION_GRAPHIC_PALETTES`), authoring data only: the catalogue expands its
   * roles into `defaults.colours` for the family's slots, under the row's own colours. Never stored.
   */
  readonly palette?: MotionGraphicPaletteId;
  readonly defaults: {
    readonly fields?: Readonly<Record<string, string>>;
    readonly fonts?: { readonly title?: TextLayerFontFamily; readonly body?: TextLayerFontFamily };
    readonly colours?: Readonly<Record<string, `#${string}`>>;
    readonly centerX: number;
    readonly centerY: number;
    readonly scale?: number;
    readonly durationSec?: number;
  };
}

/** A family and its templates, as one catalogue file exports them. */
export interface MotionGraphicFamilyEntry {
  readonly family: GraphicFamilySpec;
  readonly templates: readonly GraphicTemplateSpec[];
}

// ─── Stored shape ──────────────────────────────────────────────────────────

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const slotKeySchema = z.string().min(1).max(64);
const MAX_EDITED_SEC = 60 * 60 * 12;

function boundedRecord<T extends z.ZodType>(value: T, max: number, what: string) {
  return z.record(slotKeySchema, value).refine((record) => Object.keys(record).length <= max, { message: `at most ${max} ${what}` });
}

/**
 * A placed Motion Graphic. `startSec`/`endSec` are edited-timeline seconds (start inclusive, end
 * exclusive). `centerX`/`centerY` place its centre in percent of the canvas; `scale` is uniform.
 * Fonts are stored as plain names (an unknown one resolves to the slot default), so a font leaving
 * the list never makes a document unreadable.
 */
export const studioMotionGraphicSchema = z
  .object({
    id: z.string().min(1).max(80),
    templateId: z.string().min(1).max(80),
    startSec: z.number().finite().min(0).max(MAX_EDITED_SEC),
    endSec: z.number().finite().min(0).max(MAX_EDITED_SEC),
    centerX: z.number().min(0).max(100).default(50),
    centerY: z.number().min(0).max(100).default(50),
    scale: z.number().min(0.3).max(2.5).default(1),
    hideCaptions: z.boolean().default(false),
    fields: boundedRecord(z.string().max(MOTION_GRAPHIC_FIELD_MAX_CHARS), 24, "fields").default({}),
    images: boundedRecord(visualAssetReferenceSchema, 6, "images").default({}),
    fonts: z
      .object({
        title: z.string().min(1).max(80).optional(),
        body: z.string().min(1).max(80).optional(),
      })
      .default({}),
    colours: boundedRecord(hexColorSchema, 8, "colours").default({}),
  })
  .refine((graphic) => graphic.endSec > graphic.startSec, {
    message: "endSec must be greater than startSec",
    path: ["endSec"],
  });

export type StudioMotionGraphic = z.infer<typeof studioMotionGraphicSchema>;

// ─── Catalogue ─────────────────────────────────────────────────────────────

/** Every family, in display order. */
export const motionGraphicFamilies: readonly GraphicFamilySpec[] = MOTION_GRAPHIC_CATALOG.map((entry) => entry.family);

/**
 * Every template, in display order (families in catalogue order, then each family's templates), with its
 * palette expanded into `defaults.colours` (`paletteColours`).
 */
export const motionGraphicTemplates: readonly GraphicTemplateSpec[] = MOTION_GRAPHIC_CATALOG.flatMap(({ family, templates }) =>
  templates.map((template) =>
    template.palette === undefined
      ? template
      : { ...template, defaults: { ...template.defaults, colours: paletteColours(template.palette, family.colours.map((slot) => slot.key), template.defaults.colours) } },
  ),
);

const familiesById = new Map(motionGraphicFamilies.map((family) => [family.id, family]));
const templatesById = new Map(motionGraphicTemplates.map((template) => [template.id, template]));
const categoryLabels = new Map<string, string>(MOTION_GRAPHIC_CATEGORIES.map((category) => [category.id, category.label]));

export function findMotionGraphicTemplate(id: string): GraphicTemplateSpec | undefined {
  return templatesById.get(id);
}

export function findMotionGraphicFamily(id: string): GraphicFamilySpec | undefined {
  return familiesById.get(id);
}

/** The templates of one category, in catalogue order. */
export function motionGraphicTemplatesByCategory(category: MotionGraphicCategory): readonly GraphicTemplateSpec[] {
  return motionGraphicTemplates.filter((template) => template.category === category);
}

/** How long a newly added graphic of `template` lasts: the template's duration, else its family's. */
export function motionGraphicTemplateDurationSec(template: GraphicTemplateSpec): number {
  return template.defaults.durationSec ?? familiesById.get(template.family)?.defaultDurationSec ?? MOTION_GRAPHIC_MIN_SEC;
}

/**
 * Templates whose name, keywords, category label or family contain `query` (case-insensitive), in
 * catalogue order, optionally within one category. A blank query matches every template.
 */
export function searchMotionGraphicTemplates(query: string, category?: MotionGraphicCategory): readonly GraphicTemplateSpec[] {
  const needle = query.trim().toLocaleLowerCase();
  return motionGraphicTemplates.filter((template) => {
    if (category !== undefined && template.category !== category) return false;
    if (needle.length === 0) return true;
    const haystack = [
      template.name,
      ...template.keywords,
      categoryLabels.get(template.category) ?? template.category,
      template.family,
      template.family.replaceAll("-", " "),
    ];
    return haystack.some((value) => value.toLocaleLowerCase().includes(needle));
  });
}

// ─── Resolution ────────────────────────────────────────────────────────────

/**
 * The number inside a number field's text, for count-ups: `prefix` + `value` (with `decimals`
 * places, thousands grouped with commas when `grouping`) + `suffix` re-forms the text.
 * `"+128%"` → `{ prefix: "+", value: 128, decimals: 0, grouping: false, suffix: "%" }`.
 */
export interface ParsedGraphicNumber {
  readonly prefix: string;
  readonly value: number;
  readonly decimals: number;
  readonly grouping: boolean;
  readonly suffix: string;
}

/** A content field as a program reads it. `text` is what the user typed (cut to `maxChars`). */
export interface ResolvedGraphicField {
  readonly kind: Exclude<GraphicFieldKind, "image">;
  readonly text: string;
  /** Number fields: the number in `text`, or null when it holds none. Always null for other kinds. */
  readonly number: ParsedGraphicNumber | null;
}

export interface ResolvedMotionGraphic {
  readonly template: GraphicTemplateSpec;
  readonly family: GraphicFamilySpec;
  /** Every non-image field of the family, by key. */
  readonly fields: Readonly<Record<string, ResolvedGraphicField>>;
  /** Only the font slots the family declares. */
  readonly fonts: { readonly title?: TextLayerFontFamily; readonly body?: TextLayerFontFamily };
  /** Every colour slot of the family, by key. */
  readonly colours: Readonly<Record<string, string>>;
  /** Every image field of the family, by key; null when nothing is uploaded. */
  readonly images: Readonly<Record<string, VisualAssetReference | null>>;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const HEX_COLOUR = /^#[0-9A-Fa-f]{6}$/;

/** `text` cut to at most `maxChars` graphemes, never inside one. */
export function cutGraphemes(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let count = 0;
  for (const { index } of graphemeSegmenter.segment(text)) {
    if (count === maxChars) return text.slice(0, index);
    count += 1;
  }
  return text;
}

const NUMBER_RUN = /[-−]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[-−]?\.\d+/u;

/**
 * The number in `text`, or null when it holds none or is ambiguous. One finite number with a
 * non-numeric prefix and suffix is a number (`"$1,234.5k"`, `"+128%"`, `"2.4M"`, `"4.8 stars"`);
 * text with a second number, an exponent or a doubled sign is not (`"5/5"`, `"1e999"`, `"--3"`,
 * `"Top 10 of 20"`), nor is text with no digits (`"abc"`, `"NaN"`, an emoji). Every number field
 * reads its value through this one rule (families.md: invalid numbers use resolved defaults).
 */
export function parseGraphicNumber(text: string): ParsedGraphicNumber | null {
  const match = NUMBER_RUN.exec(text);
  if (!match) return null;
  const run = match[0];
  const prefix = text.slice(0, match.index);
  const suffix = text.slice(match.index + run.length);
  if (/[\p{Nd}\-−]/u.test(prefix) || /\p{Nd}/u.test(suffix)) return null;
  const unsigned = run.replace(/^[-−]/u, "");
  const value = Number(unsigned.replaceAll(",", "")) * (unsigned.length === run.length ? 1 : -1);
  if (!Number.isFinite(value)) return null;
  const point = unsigned.indexOf(".");
  return {
    prefix,
    value: Object.is(value, -0) ? 0 : value,
    decimals: point === -1 ? 0 : unsigned.length - point - 1,
    grouping: unsigned.includes(","),
    suffix,
  };
}

const RATING_FRACTION = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/u;

/** The scale of a rating whose maximum field is blank or not positive. */
export const MOTION_GRAPHIC_DEFAULT_SCALE = 5;

/**
 * A resolved maximum field as a rating scale: its value when positive, else 5. Programs read their
 * maximum through this, so the scale they draw is the one a typed `x / d` is judged against.
 */
export function motionGraphicScale(field: ResolvedGraphicField | undefined): number {
  const value = field?.number?.value ?? 0;
  return value > 0 ? value : MOTION_GRAPHIC_DEFAULT_SCALE;
}

/**
 * The scale a number field's `x / d` is judged against (`GraphicFieldSpec.outOf`), given the family's
 * resolved fields: a fixed `outOf`, or `motionGraphicScale` of the field it names. Undefined: no
 * fraction is accepted.
 */
export function motionGraphicScaleOf(spec: Pick<GraphicFieldSpec, "outOf">, fields: Readonly<Record<string, ResolvedGraphicField>> = {}): number | undefined {
  if (spec.outOf === undefined || typeof spec.outOf === "number") return spec.outOf;
  return motionGraphicScale(fields[spec.outOf.field]);
}

/** `x / outOf` → `x` for a rating field (see `GraphicFieldSpec.outOf`); any other text unchanged. */
function ratingNumerator(text: string, outOf: number | undefined): string {
  if (outOf === undefined) return text;
  const match = RATING_FRACTION.exec(text);
  if (!match) return text;
  const x = Number(match[1]);
  return Number(match[2]) === outOf && x >= 0 && x <= outOf ? match[1]! : text;
}

function graphemeCount(text: string): number {
  let count = 0;
  for (const _ of graphemeSegmenter.segment(text)) count += 1;
  return count;
}

/**
 * Why a number field's text would not be drawn as typed, or null when it is (a blank stays blank).
 * `invalid`: no single valid number (`parseGraphicNumber`; a rating's `x / d` on its scale reads as `x`
 * first). `too-long`: a valid number longer than the field's `maxChars` graphemes. Either way the graphic
 * draws the resolved default. `resolveMotionGraphic` judges number fields with this one rule, and the
 * settings panel uses it to say so under the field. `fields` are the graphic's resolved fields, which a
 * rating whose scale is another field (`outOf: { field }`) needs.
 */
export function motionGraphicNumberIssue(spec: Pick<GraphicFieldSpec, "maxChars" | "outOf">, text: string, fields?: Readonly<Record<string, ResolvedGraphicField>>): "invalid" | "too-long" | null {
  const raw = ratingNumerator(text, motionGraphicScaleOf(spec, fields));
  if (raw.trim() === "") return null;
  if (parseGraphicNumber(raw) === null) return "invalid";
  return graphemeCount(raw) <= (spec.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS) ? null : "too-long";
}

function isTextLayerFont(name: string | undefined): name is TextLayerFontFamily {
  return name !== undefined && Object.hasOwn(TEXT_LAYER_FONTS, name);
}

/**
 * What a family program reads for `graphic`, or null when its template is not in the catalogue.
 * Stored keys the family does not declare are ignored; a missing field, font or colour takes the
 * template's default, then the family's. A stored empty field stays empty. Text is cut to the field's
 * `maxChars` graphemes (single-line fields lose their line breaks), number fields also expose the
 * parsed number (`parseGraphicNumber`; a nonblank value holding no valid number resolves to the
 * default, text and number alike), unknown fonts and malformed colours fall back to the defaults, and uploaded images
 * are passed through for image fields only.
 */
export function resolveMotionGraphic(
  graphic: Pick<StudioMotionGraphic, "templateId" | "fields" | "images" | "fonts" | "colours">,
): ResolvedMotionGraphic | null {
  const template = templatesById.get(graphic.templateId);
  const family = template && familiesById.get(template.family);
  if (!template || !family) return null;

  const fields: Record<string, ResolvedGraphicField> = {};
  const images: Record<string, VisualAssetReference | null> = {};
  // A field whose scale is another field resolves after it.
  const refersTo = (spec: GraphicFieldSpec) => spec.outOf !== undefined && typeof spec.outOf !== "number";
  for (const spec of [...family.fields.filter((spec) => !refersTo(spec)), ...family.fields.filter(refersTo)]) {
    if (spec.kind === "image") {
      images[spec.key] = Object.hasOwn(graphic.images, spec.key) ? graphic.images[spec.key]! : null;
      continue;
    }
    const stored = Object.hasOwn(graphic.fields, spec.key) ? graphic.fields[spec.key] : undefined;
    const fallback = template.defaults.fields?.[spec.key] ?? spec.default;
    const cut = (raw: string) => cutGraphemes(spec.kind === "text" ? raw.replace(/\s*[\r\n]+\s*/gu, " ") : raw.replace(/\r\n?/gu, "\n"), spec.maxChars ?? MOTION_GRAPHIC_FIELD_MAX_CHARS);
    let text: string;
    let number: ParsedGraphicNumber | null = null;
    if (spec.kind === "number") {
      // Numbers are judged on the whole stored text, before any cut, so a cut can never turn invalid
      // input into a different valid number. An invalid number, or one too long for the field, takes
      // the resolved default, text and value together, so every readout and every drawn geometry
      // agree; a blank stays blank (unset).
      const authored = stored ?? fallback;
      const scale = motionGraphicScaleOf(spec, fields);
      if (motionGraphicNumberIssue(spec, authored, fields) === null) {
        text = ratingNumerator(authored, scale);
        number = text.trim() === "" ? null : parseGraphicNumber(text);
      } else {
        text = cut(ratingNumerator(fallback, scale));
        number = parseGraphicNumber(text);
      }
    } else {
      text = cut(stored ?? fallback);
    }
    fields[spec.key] = { kind: spec.kind, text, number };
  }

  const fonts: { title?: TextLayerFontFamily; body?: TextLayerFontFamily } = {};
  for (const role of MOTION_GRAPHIC_FONT_ROLES) {
    const slot = family.fonts[role];
    if (!slot) continue;
    const stored = graphic.fonts[role];
    fonts[role] = isTextLayerFont(stored) ? stored : (template.defaults.fonts?.[role] ?? slot.default);
  }

  const colours: Record<string, string> = {};
  for (const slot of family.colours) {
    const stored = Object.hasOwn(graphic.colours, slot.key) ? graphic.colours[slot.key] : undefined;
    colours[slot.key] = stored !== undefined && HEX_COLOUR.test(stored) ? stored : (template.defaults.colours?.[slot.key] ?? slot.default);
  }

  return { template, family, fields, fonts, colours, images };
}
