import { z } from "zod";
import { CAPTION_DYNAMIC_NAMES, CAPTION_DYNAMIC_STYLES } from "./caption-dynamic";
import { captionEmojiPaletteSchema, captionEmojiPositionSchema, captionEmojiSizeSchema, captionEmojiToneSchema } from "./caption-emojis";
import { CAPTION_FONT_NAMES } from "./caption-font";
import { CAPTION_SCENE_NAMES, CAPTION_SCENES, type CaptionSceneName } from "./caption-scene";
import { CAPTION_ANIMATION_NAMES } from "./caption-style";
import { stripCaptionEdgePunctuation, toCaptionLowerCase, toCaptionUpperCase } from "./text-script";
import { brandFontReferenceSchema } from "./timed-edits";

export const BRAND_DEFAULT_CAPTION_PRESET_ID = "brand_default";

/**
 * Words per caption cue when a preset does not choose (`wordsPerCue`). The
 * Clip Composition Plan and the studio preview both chunk an utterance's
 * visible words by the preset's `wordsPerCue`, so preview and burn-in cues
 * always match.
 */
export const DEFAULT_CAPTION_WORDS_PER_CUE = 3;

/**
 * Default vertical anchor (percent of frame height, centre of the caption
 * line) for each `position` value. Kept clear of the platform UI that covers
 * the top ~15% and bottom ~20% of a Reel, Short or TikTok. Shared by the
 * composition plan and the studio overlay so preview and export agree.
 */
export const CAPTION_POSITION_Y_DEFAULTS: Record<
  "top" | "center" | "bottom",
  number
> = {
  top: 20,
  center: 50,
  bottom: 72,
};

export const captionAnimationSchema = z.enum(CAPTION_ANIMATION_NAMES);

export type CaptionAnimation = z.infer<typeof captionAnimationSchema>;

export const captionFontNameSchema = z.enum(CAPTION_FONT_NAMES);

export const captionShadowSchema = z.enum(["none", "soft", "hard", "extrude"]);

export type CaptionShadow = z.infer<typeof captionShadowSchema>;

/**
 * Shared pure helper — the ONE place caption cue text is formatted for
 * punctuation display, consumed by Clip Composition Plan caption cues and the
 * studio preview (`caption-style-engine.tsx`'s `CaptionCue`) so preview and
 * burn-in can never fork. When `punctuation` is
 * false, strips leading/trailing punctuation from the token while preserving
 * intra-word apostrophes/hyphens; a token that is pure punctuation (e.g.
 * "...") collapses to `""` — callers (cue builders) must skip empty tokens
 * rather than render/emit a blank word. When `punctuation` is true the word
 * passes through unchanged.
 */
export function formatCaptionWord(
  word: string,
  opts: { punctuation: boolean },
): string {
  if (opts.punctuation) return word;
  return stripCaptionEdgePunctuation(word);
}

/**
 * Shared pure helper — the ONE place caption cue text gets its case, used by
 * Clip Composition Plan caption cues and the studio preview so preview text
 * can never fork from burn-in text.
 */
export function applyCaptionTextTransform(
  text: string,
  transform: CaptionPreset["textTransform"],
  language?: string | null,
): string {
  switch (transform) {
    case "uppercase":
      return toCaptionUpperCase(text, language);
    case "lowercase":
      return toCaptionLowerCase(text, language);
    case "capitalize":
      return text.replace(/(^|[\s-])(\p{L})/gu, (_match, lead: string, letter: string) => lead + toCaptionUpperCase(letter, language));
    default:
      return text;
  }
}

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** A Scene Element or extra colour id of a template. */
const sceneLookId = z.string().regex(/^[a-z0-9-]{1,32}$/);

/** The shadow kinds a Scene Look can give a template's words (`sceneShadow`). */
export const SCENE_SHADOW_KINDS = ["none", "soft", "hard", "glow"] as const;
export type SceneShadowKind = (typeof SCENE_SHADOW_KINDS)[number];

/** The classic presets' ids, in catalogue order (Dynamic and Motion presets are named after their style). */
const CLASSIC_CAPTION_PRESET_IDS = [
  "bold-pop", "blast", "punch", "spotlight", "street", "electric",
  "rise", "focus", "glass", "sticker", "frosted-glass", "highlighter",
  "bubblegum", "jelly", "candy", "retro", "afterglow", "cinema",
  "karaoke", "neon", "glitch", "flip", "typewriter", "block",
] as const;

/** Every catalogue preset id (`CAPTION_PRESETS`); a test keeps the two equal. Declared here because the schema names it. */
export const CAPTION_CATALOG_PRESET_IDS = [...CAPTION_DYNAMIC_NAMES, ...CAPTION_SCENE_NAMES, ...CLASSIC_CAPTION_PRESET_IDS] as const;
export type CaptionCatalogPresetId = (typeof CAPTION_CATALOG_PRESET_IDS)[number];

/**
 * A caption style. Sizes and stroke widths are canvas pixels (the export
 * frame, e.g. 1080 wide for 9:16); the studio scales them to the preview.
 * The schema defaults ARE the Bold Pop preset, so a clip without a stored
 * style renders as Bold Pop. The look of every field is specified in
 * caption-style.ts and rendered identically by the preview and the burn-in.
 */
export const captionPresetSchema = z.object({
  fontName: captionFontNameSchema.default("Montserrat"),
  /** Uploaded face; fontName remains the built-in fallback if it is unavailable. */
  fontAsset: brandFontReferenceSchema.nullable().optional(),
  /** Font size (the em) in canvas px. */
  fontSize: z.number().min(16).max(200).default(84),
  textTransform: z
    .enum(["uppercase", "lowercase", "capitalize", "none"])
    .default("uppercase"),
  /** Letter spacing in em. */
  letterSpacing: z.number().min(-0.1).max(0.5).default(-0.01),
  primaryColor: hexColor.default("#FFFFFF"),
  /** Colour of the active (currently spoken) word. */
  highlightColor: hexColor.default("#FFE11A"),
  outlineColor: hexColor.default("#000000"),
  /** Stroke around the glyphs, canvas px. */
  outlineWidth: z.number().int().min(0).max(16).default(7),
  /** Second stroke outside the first, canvas px (die-cut sticker look). */
  outerOutlineColor: hexColor.optional(),
  outerOutlineWidth: z.number().int().min(0).max(16).optional(),
  shadow: captionShadowSchema.default("soft"),
  shadowColor: hexColor.default("#000000"),
  /** Glow behind every visible word. */
  glowColor: hexColor.optional(),
  /** Glow behind the active word; wins over `glowColor` for that word. */
  highlightGlowColor: hexColor.optional(),
  glowIntensity: z.number().min(0).max(20).optional(),
  /** Rounded pill behind the active word. */
  highlightBoxColor: hexColor.optional(),
  highlightBoxOpacity: z.number().min(0).max(1).optional(),
  /** Rounded plate behind the whole cue. */
  backgroundColor: hexColor.optional(),
  backgroundOpacity: z.number().min(0).max(1).optional(),
  animation: captionAnimationSchema.default("pop"),
  wordsPerCue: z.number().int().min(1).max(5).default(DEFAULT_CAPTION_WORDS_PER_CUE),
  position: z.enum(["bottom", "top", "center"]).default("bottom"),
  positionX: z.number().min(0).max(100).optional(),
  positionY: z.number().min(0).max(100).optional(),
  /** Caption Emojis on/off: draws `studioEdits.captionEmojis` on every preset kind. Absent = off. */
  emojis: z.boolean().optional(),
  /** Emoji colours; absent = matched to the template (`captionEmojiPalette`). */
  emojiPalette: captionEmojiPaletteSchema.optional(),
  /** Emoji size as a multiple of the default; absent = 1. */
  emojiSize: captionEmojiSizeSchema.optional(),
  /** Emoji side of the cue; absent = auto. */
  emojiPosition: captionEmojiPositionSchema.optional(),
  /** Sticker look (tilt, white outline, hard shadow); absent = on, false draws the art flat. */
  emojiSticker: z.boolean().optional(),
  /** Skin tone (1 to 5) of every emoji with skin that has no tone of its own (the AI's); absent = the default yellow. */
  emojiTone: captionEmojiToneSchema.min(1).optional(),
  /** Subtitle display on/off (vizard-parity Phase C). Absent/true = shown;
   *  false hides subtitle burn-in AND the studio's on-video caption overlay
   *  (style controls stay live either way — only display is gated). */
  visible: z.boolean().optional(),
  /** Punctuation on/off (vizard-parity Phase C). Absent/true = keep
   *  punctuation as transcribed; false routes cue text through
   *  `formatCaptionWord` in both the composition plan and the preview. */
  punctuation: z.boolean().optional(),
  /**
   * Dynamic Style (caption-dynamic.ts). Absent = classic single-line caption.
   * When set, `fontSize` is the body size S, `primaryColor` the body colour,
   * `highlightColor` the hero colour and `accentColor` the third colour;
   * `highlightBoxColor` and `backgroundColor` do nothing.
   */
  dynamic: z.enum(CAPTION_DYNAMIC_NAMES).optional(),
  /** Built-in face for roles on the hero font slot. Defaults to the style's hero font. */
  heroFontName: captionFontNameSchema.optional(),
  /** Third colour (tile fill, alternate hero, decorations). Defaults per style. */
  accentColor: hexColor.optional(),
  /** Multiplies the hero size after fill-to-width. 1 = the style's size. */
  emphasisScale: z.number().min(0.7).max(1.4).optional(),
  /**
   * Curved rows (spec 5.11): positive arches (the middle higher than the ends), negative bows.
   * Absent or 0 = straight. Dynamic styles without tiles only; text that would break when split
   * into clusters keeps straight rows (`captionBlockCurve`).
   */
  curve: z.number().min(-1).max(1).optional(),
  /**
   * Scene Style (caption-scene.ts). Absent = classic or Dynamic. When set, a program of that
   * name draws every cue of the target as a Caption Scene. `fontSize` is the sample's body size
   * times the user's size scale, `primaryColor`, `highlightColor`, `accentColor` and
   * `shadowColor` are the colours the template maps. The template owns its motion; its Scene
   * Look (ADR 0026) is what the user may change on top: the text face (`sceneFontName`, or an
   * upload in `fontAsset`), the hero face (`heroFontName`), the case (`textTransform`, `"none"` =
   * the template's own), the outline and shadow (`sceneOutlineWidth` + `outlineColor`,
   * `sceneShadow` + `shadowColor`), hidden Scene Elements (`sceneHidden`), extra template colours
   * (`sceneColours`) and `wordsPerCue`. Every look field absent = the template's own, so a clip
   * that sets none renders as the sample. The classic-only fields do nothing here (the emoji
   * fields still apply). Never together with `dynamic`.
   */
  scene: z.enum(CAPTION_SCENE_NAMES).optional(),
  /** The catalogue preset this look came from (set when a preset is picked): keeps its name, card and Reset after edits. */
  presetId: z.enum(CAPTION_CATALOG_PRESET_IDS).optional(),
  /** Scene Style text face; absent = the template's. With `fontAsset` and no `sceneFontName`, the template's face is the upload's fallback. */
  sceneFontName: captionFontNameSchema.optional(),
  /** Scene Style outline, 1080-reference px with `outlineColor`; 0 strips the template's own outlines. Absent = the template's. */
  sceneOutlineWidth: z.number().int().min(0).max(16).optional(),
  /** Scene Style word shadow with `shadowColor`; `"none"` removes the template's word shadows. Absent = the template's. */
  sceneShadow: z.enum(SCENE_SHADOW_KINDS).optional(),
  /** Scene Elements the user hid (the template's element ids): sorted, unique, absent when none. */
  sceneHidden: z.array(sceneLookId).min(1).max(32)
    .refine((ids) => ids.every((id, at) => at === 0 || ids[at - 1]! < id), { message: "Hidden Scene Elements are sorted and unique" })
    .optional(),
  /**
   * Dynamic Style elements the user hid (`captionStyleElements`: a decoration kind, or `gradient`): sorted, unique, absent
   * when none. Read only by the shared block geometry, so both renderers drop the same element.
   */
  dynamicHidden: z.array(sceneLookId).min(1).max(32)
    .refine((ids) => ids.every((id, at) => at === 0 || ids[at - 1]! < id), { message: "Hidden Dynamic elements are sorted and unique" })
    .optional(),
  /** Extra template colours by the template's colour id (plates, tapes, bars); absent when none is changed. */
  sceneColours: z.record(sceneLookId, hexColor)
    .refine((colours) => { const count = Object.keys(colours).length; return count >= 1 && count <= 12; }, { message: "1 to 12 Scene colours" })
    .optional(),
}).refine((preset) => !(preset.scene && preset.dynamic), {
  message: "A caption preset is either a Dynamic Style or a Scene Style, not both",
  path: ["scene"],
}).refine((preset) => preset.presetId === undefined || captionPresetIdFits(preset.presetId, preset), {
  message: "presetId names a catalogue preset of another kind than the look (a Scene or Dynamic id must equal `scene` or `dynamic`; a classic id has neither)",
  path: ["presetId"],
});

const SCENE_IDS: ReadonlySet<string> = new Set(CAPTION_SCENE_NAMES);
const DYNAMIC_IDS: ReadonlySet<string> = new Set(CAPTION_DYNAMIC_NAMES);

/** Whether a catalogue id can be the origin of a look: a Scene or Dynamic preset is named after its style, a classic one draws neither. */
function captionPresetIdFits(id: string, preset: { readonly scene?: string | undefined; readonly dynamic?: string | undefined }): boolean {
  if (SCENE_IDS.has(id)) return preset.scene === id;
  if (DYNAMIC_IDS.has(id)) return preset.dynamic === id;
  return preset.scene === undefined && preset.dynamic === undefined;
}

export type CaptionPreset = z.infer<typeof captionPresetSchema>;
export type CaptionPresetInput = z.input<typeof captionPresetSchema>;

function captionEmojiPalettesEqual(left: CaptionPreset["emojiPalette"], right: CaptionPreset["emojiPalette"]): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.a === right.a && left.b === right.b && left.c === right.c;
}

/** Field-aware equality, including the immutable uploaded-font reference and the emoji palette. */
export function captionPresetsEqual(
  left: CaptionPreset,
  right: CaptionPreset,
): boolean {
  if (left === right) return true;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<keyof CaptionPreset>;
  for (const key of keys) {
    if (key === "fontAsset") {
      if ((left.fontAsset?.id ?? null) !== (right.fontAsset?.id ?? null) ||
          (left.fontAsset?.fingerprint ?? null) !== (right.fontAsset?.fingerprint ?? null)) return false;
      continue;
    }
    if (key === "emojiPalette") {
      if (!captionEmojiPalettesEqual(left.emojiPalette, right.emojiPalette)) return false;
      continue;
    }
    if (!lookFieldEqual(key, left, right)) return false;
  }
  return true;
}

/** One field of two presets, the hidden-element lists and the Scene colour record by value. */
function lookFieldEqual(key: keyof CaptionPreset, left: CaptionPreset, right: CaptionPreset): boolean {
  if (key === "sceneHidden" || key === "dynamicHidden") {
    const a = left[key] ?? [];
    const b = right[key] ?? [];
    return a.length === b.length && a.every((id, at) => id === b[at]);
  }
  if (key === "sceneColours") {
    const a = left.sceneColours ?? {};
    const b = right.sceneColours ?? {};
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((id) => a[id]?.toUpperCase() === b[id]?.toUpperCase());
  }
  return left[key] === right[key];
}

/**
 * The canonical caption preset built entirely from the schema defaults
 * (Bold Pop). Derived via `captionPresetSchema.parse({})` so it can never
 * drift from the schema.
 */
export const DEFAULT_CAPTION_PRESET: CaptionPreset = captionPresetSchema.parse({});

export type CaptionPresetGroup = "Dynamic" | "Motion" | "Bold" | "Clean" | "Expressive" | "Effects";

/** Gallery order: Dynamic Styles first, then the Motion (Scene) Styles. */
export const CAPTION_PRESET_GROUPS = ["Dynamic", "Motion", "Bold", "Clean", "Expressive", "Effects"] as const satisfies readonly CaptionPresetGroup[];

export interface NamedCaptionPreset {
  id: string;
  name: string;
  group: CaptionPresetGroup;
  preset: CaptionPreset;
}

function namedPreset<const Id extends CaptionCatalogPresetId>(
  id: Id,
  name: string,
  group: CaptionPresetGroup,
  preset: CaptionPresetInput,
): { id: Id; name: string; group: CaptionPresetGroup; preset: CaptionPreset } {
  // The named return type keeps the catalog's emitted declaration small (TS7056).
  return { id, name, group, preset: captionPresetSchema.parse(preset) };
}

/** A Scene Style preset: the id is the scene's name, its colours, size and cue length are the sample's. */
function scenePreset<const Scene extends CaptionSceneName>(scene: Scene) {
  const meta = CAPTION_SCENES[scene];
  return namedPreset(scene, meta.name, "Motion", {
    scene,
    fontName: meta.fontName,
    fontSize: meta.bodyPx,
    textTransform: "none",
    letterSpacing: 0,
    primaryColor: meta.colours.primary,
    highlightColor: meta.colours.highlight,
    accentColor: meta.colours.accent,
    outlineWidth: 0,
    shadow: "none",
    animation: "fade",
    wordsPerCue: meta.wordsPerCue,
  });
}

export const CAPTION_PRESETS = [
  // Dynamic
  namedPreset("headline", "Headline", "Dynamic", {
    dynamic: "headline", fontName: "Inter SemiBold", fontSize: 80, textTransform: "none", letterSpacing: 0,
    primaryColor: "#FFFFFF", highlightColor: "#36B780", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
  }),
  namedPreset("editorial", "Editorial", "Dynamic", {
    dynamic: "editorial", fontName: "Inter SemiBold", fontSize: 68, textTransform: "lowercase", letterSpacing: 0,
    primaryColor: "#F6EFE4", highlightColor: "#F6EFE4", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
  }),
  namedPreset("cutout", "Cutout", "Dynamic", {
    dynamic: "cutout", fontName: "Anton", fontSize: 105, textTransform: "uppercase", letterSpacing: 0,
    primaryColor: "#F5923E", highlightColor: "#F5923E", outlineWidth: 0, shadow: "none", animation: "drop", wordsPerCue: 5,
  }),
  namedPreset("marker", "Marker", "Dynamic", {
    dynamic: "marker", fontName: "Inter SemiBold", fontSize: 52, textTransform: "lowercase", letterSpacing: 0,
    primaryColor: "#FFFFFF", highlightColor: "#FFD248", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
  }),
  namedPreset("stack", "Stack", "Dynamic", {
    dynamic: "stack", fontName: "Inter Regular", fontSize: 64, textTransform: "lowercase", letterSpacing: 0,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
  }),
  namedPreset("groove", "Groove", "Dynamic", {
    dynamic: "groove", fontName: "DM Serif Display", fontSize: 80, textTransform: "uppercase", letterSpacing: 0,
    primaryColor: "#FFFFFF", highlightColor: "#F59ABB", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
  }),
  namedPreset("arc", "Arc", "Dynamic", {
    dynamic: "arc", fontName: "DM Serif Display", fontSize: 64, textTransform: "none", letterSpacing: 0,
    primaryColor: "#F3E9C6", highlightColor: "#F3E9C6", outlineWidth: 0, shadow: "soft", animation: "slide", wordsPerCue: 4,
    curve: 0.55,
  }),
  // Motion (Scene Styles): one preset per sample template, its colours and size from the sample.
  scenePreset("lyrics"),
  scenePreset("dialogue"),
  scenePreset("dossier"),
  scenePreset("hollow"),
  scenePreset("signal"),
  scenePreset("track"),
  scenePreset("bulletin"),
  scenePreset("ticker"),
  scenePreset("flap"),
  scenePreset("index"),
  scenePreset("punchline"),
  scenePreset("doodle"),
  scenePreset("velocity"),
  scenePreset("wordform"),
  scenePreset("chrome"),
  scenePreset("reveal"),
  scenePreset("spine"),
  scenePreset("boom"),
  scenePreset("aura"),
  scenePreset("wonky"),
  scenePreset("verified"),
  scenePreset("cursor"),
  scenePreset("premiere"),
  scenePreset("tape"),
  scenePreset("beat"),
  scenePreset("stretch"),
  scenePreset("hype"),
  scenePreset("wallpaper"),
  scenePreset("slice"),
  scenePreset("arthouse"),
  scenePreset("heft"),
  scenePreset("popup"),
  scenePreset("trail"),
  scenePreset("ransom"),
  scenePreset("ledge"),
  scenePreset("cascade"),
  scenePreset("orbit"),
  scenePreset("shuffle"),
  scenePreset("squash"),
  scenePreset("slab"),
  scenePreset("labels"),
  scenePreset("googly"),
  scenePreset("bubble"),
  scenePreset("strike"),
  scenePreset("seventies"),
  scenePreset("thermal"),
  scenePreset("slot"),
  scenePreset("inkup"),
  scenePreset("primer"),
  scenePreset("manifesto"),
  scenePreset("swipe"),
  scenePreset("match"),
  scenePreset("scribble"),
  scenePreset("barrel"),
  scenePreset("pills"),
  scenePreset("pixel"),
  scenePreset("diecut"),
  scenePreset("sticky"),
  scenePreset("brute"),
  scenePreset("mdrn"),
  scenePreset("crosstape"),
  scenePreset("gumdrop"),
  scenePreset("flowing"),
  scenePreset("trace"),
  scenePreset("snipsnap"),
  scenePreset("anime"),
  scenePreset("tunnel"),
  scenePreset("broadway"),
  scenePreset("ripple"),
  scenePreset("bento"),
  scenePreset("liquid"),
  scenePreset("blinds"),
  scenePreset("receipt"),
  scenePreset("chronicle"),
  scenePreset("combo"),
  scenePreset("rainbow"),
  scenePreset("tilt"),
  scenePreset("vibes"),
  scenePreset("pixelpop"),
  scenePreset("funky"),
  scenePreset("glint"),
  scenePreset("marquee"),
  scenePreset("horizon"),
  scenePreset("halftone"),
  scenePreset("swoosh"),
  scenePreset("keycap"),
  scenePreset("splat"),
  scenePreset("sketch"),
  scenePreset("handheld"),
  scenePreset("helium"),
  scenePreset("capsule"),
  scenePreset("pentool"),
  scenePreset("toon"),
  scenePreset("drip"),
  scenePreset("controller"),
  scenePreset("arcade"),
  scenePreset("clutch"),
  scenePreset("momentum"),
  scenePreset("scoreboard"),
  scenePreset("headshot"),
  scenePreset("bitmap"),
  scenePreset("rift"),
  scenePreset("overdrive"),
  scenePreset("alloy"),
  scenePreset("popout"),
  scenePreset("filament"),
  scenePreset("fracture"),
  scenePreset("ruckus"),
  scenePreset("prism"),
  // Bold
  namedPreset("bold-pop", "Bold Pop", "Bold", {
    fontName: "Montserrat", fontSize: 84, textTransform: "uppercase", letterSpacing: -0.01,
    primaryColor: "#FFFFFF", highlightColor: "#FFE11A", outlineWidth: 7, shadow: "soft", animation: "pop",
  }),
  namedPreset("blast", "Blast", "Bold", {
    fontName: "Luckiest Guy", fontSize: 88, textTransform: "uppercase", letterSpacing: 0.02,
    primaryColor: "#FFFFFF", highlightColor: "#48FF6E", outlineWidth: 8, shadow: "hard", animation: "bounce",
  }),
  namedPreset("punch", "Punch", "Bold", {
    fontName: "Anton", fontSize: 132, textTransform: "uppercase", letterSpacing: 0.01,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 7, shadow: "soft", animation: "punch", wordsPerCue: 1,
  }),
  namedPreset("spotlight", "Spotlight", "Bold", {
    fontName: "Poppins", fontSize: 76, textTransform: "none", letterSpacing: -0.01,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 0, shadow: "soft",
    highlightBoxColor: "#6C4DFF", highlightBoxOpacity: 1, animation: "pop",
  }),
  namedPreset("street", "Street", "Bold", {
    fontName: "Oswald", fontSize: 88, textTransform: "uppercase", letterSpacing: 0.04,
    primaryColor: "#AAFF00", highlightColor: "#FFFFFF", outlineWidth: 8, shadow: "soft", animation: "bounce",
  }),
  namedPreset("electric", "Electric", "Bold", {
    fontName: "Anton", fontSize: 88, textTransform: "uppercase", letterSpacing: 0.04,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 7, shadow: "soft",
    highlightBoxColor: "#3B82F6", highlightBoxOpacity: 1, animation: "pop",
  }),
  // Clean
  namedPreset("rise", "Rise", "Clean", {
    fontName: "Inter", fontSize: 78, textTransform: "none", letterSpacing: -0.02,
    primaryColor: "#FFFFFF", highlightColor: "#C6FF3D", outlineWidth: 0, shadow: "soft", animation: "rise",
  }),
  namedPreset("focus", "Focus", "Clean", {
    fontName: "Inter SemiBold", fontSize: 68, textTransform: "none", letterSpacing: -0.015,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 0, shadow: "soft", animation: "focus", wordsPerCue: 4,
  }),
  namedPreset("glass", "Glass", "Clean", {
    fontName: "Inter", fontSize: 64, textTransform: "none", letterSpacing: -0.015,
    primaryColor: "#FFFFFF", highlightColor: "#7CE0FF", outlineWidth: 0, shadow: "none",
    backgroundColor: "#0B0D12", backgroundOpacity: 0.62, animation: "pop", wordsPerCue: 4,
  }),
  namedPreset("sticker", "Sticker", "Clean", {
    fontName: "Poppins", fontSize: 68, textTransform: "none", letterSpacing: -0.01,
    primaryColor: "#111111", highlightColor: "#FF2E63", outlineWidth: 0, shadow: "none",
    backgroundColor: "#FFFFFF", backgroundOpacity: 1, animation: "pop",
  }),
  namedPreset("frosted-glass", "Frosted Glass", "Clean", {
    fontName: "Open Sans", fontSize: 64, textTransform: "none", letterSpacing: 0.01,
    primaryColor: "#FFFFFF", highlightColor: "#4ADE80", outlineWidth: 0, shadow: "none",
    backgroundColor: "#0F172A", backgroundOpacity: 0.78, animation: "pop",
  }),
  namedPreset("highlighter", "Highlighter", "Clean", {
    fontName: "Roboto", fontSize: 74, textTransform: "capitalize", letterSpacing: 0.01,
    primaryColor: "#F2F2F2", highlightColor: "#FFFFFF", outlineColor: "#1A1A2E", outlineWidth: 4, shadow: "soft",
    highlightBoxColor: "#FF3CAC", highlightBoxOpacity: 1, animation: "pop",
  }),
  // Expressive
  namedPreset("bubblegum", "Bubblegum", "Expressive", {
    fontName: "Titan One", fontSize: 90, textTransform: "lowercase", letterSpacing: 0.01,
    primaryColor: "#FFFFFF", highlightColor: "#FFE45C", outlineColor: "#FF4F9A", outlineWidth: 8,
    shadow: "hard", shadowColor: "#7A1F4A", animation: "bounce", wordsPerCue: 2,
  }),
  namedPreset("jelly", "Jelly", "Expressive", {
    fontName: "Lilita One", fontSize: 96, textTransform: "uppercase", letterSpacing: 0.02,
    primaryColor: "#FFFFFF", highlightColor: "#A3FF12", outlineColor: "#7C3AED", outlineWidth: 9,
    shadow: "hard", shadowColor: "#2E1065", animation: "jelly", wordsPerCue: 2,
  }),
  namedPreset("candy", "Candy", "Expressive", {
    fontName: "Titan One", fontSize: 82, textTransform: "uppercase", letterSpacing: 0.02,
    primaryColor: "#FF5FA2", highlightColor: "#FFD23F", outlineColor: "#FFFFFF", outlineWidth: 7,
    outerOutlineColor: "#3B1C5A", outerOutlineWidth: 5, shadow: "soft", animation: "pop",
  }),
  namedPreset("retro", "Retro", "Expressive", {
    fontName: "Dela Gothic One", fontSize: 70, textTransform: "uppercase", letterSpacing: 0.01,
    primaryColor: "#FFF3D6", highlightColor: "#59F0D2", outlineColor: "#1A1A1A", outlineWidth: 4,
    shadow: "hard", shadowColor: "#FF5C39", animation: "pop",
  }),
  namedPreset("afterglow", "Afterglow", "Expressive", {
    fontName: "Unbounded", fontSize: 70, textTransform: "lowercase", letterSpacing: -0.02,
    primaryColor: "#FFFFFF", highlightColor: "#FFD6F5", outlineWidth: 0, shadow: "soft",
    highlightGlowColor: "#FF4FD8", glowIntensity: 14, animation: "fade",
  }),
  namedPreset("cinema", "Cinema", "Expressive", {
    fontName: "Instrument Serif", fontSize: 106, textTransform: "lowercase", letterSpacing: 0,
    primaryColor: "#F6EFE4", highlightColor: "#F2C46D", outlineWidth: 0, shadow: "soft", animation: "blur",
  }),
  // Effects
  namedPreset("karaoke", "Karaoke", "Effects", {
    fontName: "Bebas Neue", fontSize: 96, textTransform: "uppercase", letterSpacing: 0.04,
    primaryColor: "#FFFFFF", highlightColor: "#00FF88", outlineWidth: 6, shadow: "soft", animation: "karaoke",
  }),
  namedPreset("neon", "Neon", "Effects", {
    fontName: "Righteous", fontSize: 80, textTransform: "uppercase", letterSpacing: 0.04,
    primaryColor: "#FFE9FB", highlightColor: "#E9FDFF", outlineWidth: 0, shadow: "none",
    glowColor: "#FF2BD6", highlightGlowColor: "#22E4FF", glowIntensity: 16, animation: "neon",
  }),
  namedPreset("glitch", "Glitch", "Effects", {
    fontName: "Chakra Petch", fontSize: 80, textTransform: "uppercase", letterSpacing: 0.02,
    primaryColor: "#FFFFFF", highlightColor: "#FFFFFF", outlineWidth: 0, shadow: "soft", animation: "glitch",
  }),
  namedPreset("flip", "Flip", "Effects", {
    fontName: "Bricolage Grotesque", fontSize: 84, textTransform: "none", letterSpacing: -0.02,
    primaryColor: "#FFFFFF", highlightColor: "#FF8A3D", outlineWidth: 0, shadow: "soft", animation: "flip",
  }),
  namedPreset("typewriter", "Typewriter", "Effects", {
    fontName: "Courier Prime", fontSize: 70, textTransform: "none", letterSpacing: -0.02,
    primaryColor: "#F5F1E8", highlightColor: "#FFFFFF", outlineWidth: 0, shadow: "soft",
    animation: "typewriter", wordsPerCue: 4,
  }),
  namedPreset("block", "Block", "Effects", {
    fontName: "Archivo Black", fontSize: 82, textTransform: "uppercase", letterSpacing: -0.01,
    primaryColor: "#FFD84D", highlightColor: "#FFFFFF", outlineColor: "#14161C", outlineWidth: 4,
    shadow: "extrude", shadowColor: "#14161C", animation: "pop",
  }),
] as const satisfies readonly NamedCaptionPreset[];

export const captionPresetIds = [
  BRAND_DEFAULT_CAPTION_PRESET_ID,
  ...CAPTION_PRESETS.map((preset) => preset.id),
] as const;

export const captionPresetIdSchema = z.enum(captionPresetIds);
export type CaptionPresetId = z.infer<typeof captionPresetIdSchema>;

export const captionPresetOptions = [
  { id: BRAND_DEFAULT_CAPTION_PRESET_ID, name: "Brand default", preset: null },
  ...CAPTION_PRESETS,
] as const;

export function isBrandDefaultCaptionPresetId(id: string) {
  return id === BRAND_DEFAULT_CAPTION_PRESET_ID;
}

export function getCaptionPresetById(id: string): NamedCaptionPreset | undefined {
  return CAPTION_PRESETS.find((preset) => preset.id === id);
}

/** Fields that describe where a caption sits or whether it shows, not how it looks. */
const CAPTION_PLACEMENT_FIELDS = new Set<keyof CaptionPreset>([
  "position",
  "positionX",
  "positionY",
  "emojis",
  "emojiPalette",
  "emojiSize",
  "emojiPosition",
  "emojiSticker",
  "emojiTone",
  "visible",
  "punctuation",
]);

/** The catalog preset whose look `preset` still has unchanged, if any (`presetId` is identity, not look, and is not compared). */
export function matchCaptionPreset(preset: CaptionPreset): NamedCaptionPreset | undefined {
  return CAPTION_PRESETS.find((named) => {
    const keys = new Set([...Object.keys(named.preset), ...Object.keys(preset)]) as Set<keyof CaptionPreset>;
    for (const key of keys) {
      if (CAPTION_PLACEMENT_FIELDS.has(key) || key === "presetId") continue;
      if (key === "fontAsset") {
        if (named.preset.fontAsset?.id !== preset.fontAsset?.id || named.preset.fontAsset?.fingerprint !== preset.fontAsset?.fingerprint) return false;
        continue;
      }
      if (!lookFieldEqual(key, named.preset, preset)) return false;
    }
    return true;
  });
}

/** How `positionX` is read: the caption's centre, or a left-aligned block's left edge. */
function captionHorizontalAnchor(preset: CaptionPreset): "center" | "left" {
  return preset.dynamic ? CAPTION_DYNAMIC_STYLES[preset.dynamic].align : "center";
}

/**
 * Applies a catalog preset's look to `current`, keeping the user's placement
 * and display toggles. `positionX` is dropped when the two looks read it
 * differently (centre against left edge), so the new look takes its own default.
 * Every look field the named preset does not set is cleared (the Scene Look with
 * them), and `presetId` names the preset picked.
 */
export function applyCaptionPresetLook(current: CaptionPreset, named: NamedCaptionPreset): CaptionPreset {
  const placement: Partial<CaptionPreset> = {};
  const anchorChanges = captionHorizontalAnchor(current) !== captionHorizontalAnchor(named.preset);
  for (const key of CAPTION_PLACEMENT_FIELDS) {
    if (key === "positionX" && anchorChanges) continue;
    if (current[key] !== undefined) Object.assign(placement, { [key]: current[key] });
  }
  // A look built in place (a brand's default captions) is not a catalogue preset and names none.
  const presetId = isCaptionCatalogPresetId(named.id) ? { presetId: named.id } : {};
  return { ...named.preset, ...placement, ...presetId };
}

/**
 * The Brand Template reducer shared by the Studio and the campaign service: the template's look
 * replaces the clip's, while the clip keeps its hand-placed X/Y and the placement and display
 * toggles the template does not set. Only placement fields survive from the clip, so none of its
 * look (its kind, `presetId`, Scene Look, upload, Dynamic fields) can leak into a template that
 * does not set them. The clip's font size is kept only between looks that measure it in the same
 * units (a Scene Style's size is its own sample size times the user's scale, a Dynamic Style's its
 * own), and `positionX` is dropped when the two looks read it differently (centre against left edge).
 */
export function applyCaptionTemplate(current: CaptionPreset, template: CaptionPreset): CaptionPreset {
  const kept: Partial<CaptionPreset> = {};
  for (const key of CAPTION_PLACEMENT_FIELDS) {
    if (current[key] !== undefined) Object.assign(kept, { [key]: current[key] });
  }
  const sameUnits = current.scene === template.scene && current.dynamic === template.dynamic;
  const anchorChanges = captionHorizontalAnchor(current) !== captionHorizontalAnchor(template);
  const next: CaptionPreset = { ...kept, ...template, ...(sameUnits ? { fontSize: current.fontSize } : {}) };
  // JSON transport omits absent coordinates; both reducers produce the same canonical value.
  if (current.positionX === undefined || anchorChanges) delete next.positionX;
  else next.positionX = current.positionX;
  if (current.positionY === undefined) delete next.positionY;
  else next.positionY = current.positionY;
  return next;
}

const CATALOG_IDS: ReadonlySet<string> = new Set(CAPTION_CATALOG_PRESET_IDS);

export function isCaptionCatalogPresetId(id: string): id is CaptionCatalogPresetId {
  return CATALOG_IDS.has(id);
}
