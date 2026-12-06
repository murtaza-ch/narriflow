import {
  CAPTION_EMPHASIS_OVERRIDE_LIMIT,
  CAPTION_MOTIONS,
  CAPTION_PRESETS,
  applyCaptionPresetLook,
  captionBlockAnimation,
  isCaptionCatalogPresetId,
  captionPresetsEqual,
  captionStyleCurves,
  matchCaptionPreset,
  type CaptionFontName,
  type NamedCaptionPreset,
  captionDynamicStyle,
  captionSceneDefaultPositionY,
  captionSceneMeta,
  captionStyleDrawsHero,
  captionHeroGradient,
  captionStyleElements,
  captionStyleUsesAccent,
  isDynamicOnlyMotion,
  type CaptionAnimation,
  type CaptionDynamicStyle,
  type CaptionEmphasisOverride,
  type CaptionPreset,
  type CaptionSceneMeta,
} from "@narriflow/validators";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { captionSceneCapabilities, sceneLocked } from "@narriflow/caption-scene";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";
import type { BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { type BrowserRequestFailure, upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import type { CaptionEmphasisChange } from "../studio-shell";

// Pure decisions behind the Captions panel's Customize tab (spec section 7):
// which motions a preset may pick, and the Emphasis row for the cue under the
// playhead.

/** The Scene Style of `preset` (its sample's facts), or null when it is not one. */
export function captionPanelScene(preset: Pick<CaptionPreset, "scene">): CaptionSceneMeta | null {
  return preset.scene ? captionSceneMeta(preset.scene) : null;
}

/** The Dynamic Style of `preset`, or null for a classic preset. */
export function captionPanelStyle(preset: Pick<CaptionPreset, "dynamic">): CaptionDynamicStyle | null {
  return preset.dynamic ? captionDynamicStyle(preset.dynamic) : null;
}

/**
 * Motions the Animation picker lists. A Dynamic Style lists the word-reveal
 * motions a block can enter with (no renderer effect, no jelly), including the
 * dynamic-only ones. A classic preset never lists a dynamic-only motion.
 */
export function captionPanelAnimations(style: CaptionDynamicStyle | null): CaptionAnimation[] {
  const ids = Object.keys(CAPTION_MOTIONS) as CaptionAnimation[];
  return style
    ? ids.filter((id) => captionBlockAnimation({ animation: id }, style) === id)
    : ids.filter((id) => !isDynamicOnlyMotion(CAPTION_MOTIONS[id]));
}

/**
 * The colour fields a Dynamic Style's Customize panel shows: Text always, Hero only for a style
 * that draws a hero (not Cutout), Accent only for a style that draws the accent slot. A style
 * without a hero also hides the Emphasis row, Hero font and Emphasis size (`captionStyleDrawsHero`).
 */
export function captionPanelColors(style: CaptionDynamicStyle, dynamicHidden?: readonly string[]): readonly ("text" | "hero" | "accent")[] {
  return [
    "text",
    ...(captionStyleDrawsHero(style) ? (["hero"] as const) : []),
    ...(captionStyleUsesAccent(style, dynamicHidden) ? (["accent"] as const) : []),
  ];
}

/** Whether the preset draws a hero word, so its Customize tab has the Emphasis controls (a Scene Style with automatic emphasis, or a Dynamic Style with a hero). */
export function captionPresetHasEmphasis(preset: Pick<CaptionPreset, "scene" | "dynamic">): boolean {
  const scene = captionPanelScene(preset);
  if (scene) return scene.emphasis === "auto";
  const style = captionPanelStyle(preset);
  return style ? captionPanelColors(style).includes("hero") : false;
}

/** "auto": no override in the cue; "none": every word is plain; "custom": a chosen hero. */
export type CaptionEmphasisMode = "auto" | "none" | "custom";

export interface CaptionEmphasisChip {
  /** Indices into the layer's words: one word, or two for a joined hero. */
  readonly indices: readonly number[];
  readonly text: string;
  readonly hero: boolean;
}

export interface CaptionEmphasisRow {
  /** One chip per word; a 2-word hero is one chip. */
  readonly chips: readonly CaptionEmphasisChip[];
  /** False for dub captions (no Word Keys): they use automatic emphasis only. */
  readonly editable: boolean;
  readonly mode: CaptionEmphasisMode;
  /** The hero is one word with a next word in the cue, so "Join next" can pair them. */
  readonly canJoin: boolean;
  /** The hero spans two words. */
  readonly joined: boolean;
}

type EmphasisLayer = Pick<CompositionCaptionVisualLayer, "block" | "words" | "scene">;

/** The roles, texts and Word Keys of a cue: a Dynamic Style's block, or a Scene Style's scene facts. */
function cueRoles(layer: EmphasisLayer): { readonly roles: readonly string[]; readonly texts: readonly string[]; readonly keys: readonly (string | null)[] } | null {
  if (layer.block) return layer.block;
  if (layer.scene) return { roles: layer.scene.roles, texts: layer.words.map((word) => word.text), keys: layer.scene.keys };
  return null;
}

function heroSpan(roles: readonly string[]): readonly [number, number] | null {
  const first = roles.indexOf("hero");
  return first < 0 ? null : [first, roles.lastIndexOf("hero")];
}

/** The Emphasis row for a block cue, or null when the layer is not a block. */
export function captionEmphasisRow(
  layer: EmphasisLayer,
  overrides: Readonly<Record<string, CaptionEmphasisOverride>> | undefined,
): CaptionEmphasisRow | null {
  const block = cueRoles(layer);
  if (!block || block.texts.length === 0) return null;
  const span = heroSpan(block.roles);
  const chips: CaptionEmphasisChip[] = [];
  for (let index = 0; index < block.texts.length; index++) {
    if (span && index === span[0] && span[1] > span[0]) {
      chips.push({ indices: [span[0], span[1]], text: `${block.texts[span[0]]} ${block.texts[span[1]]}`, hero: true });
      index = span[1];
      continue;
    }
    chips.push({ indices: [index], text: block.texts[index]!, hero: span !== null && index === span[0] });
  }
  const keys = cueKeys(layer);
  const editable = keys.length === block.keys.length && keys.length > 0;
  const values = keys.map((key) => overrides?.[key]);
  const mode: CaptionEmphasisMode = values.every((value) => value === undefined)
    ? "auto"
    : values.every((value) => value === "plain")
      ? "none"
      : "custom";
  const joined = span !== null && span[1] > span[0];
  return {
    chips,
    editable,
    mode,
    joined,
    canJoin: editable && span !== null && !joined && span[0] < block.texts.length - 1,
  };
}

/** The cue's distinct Word Keys (none for dub captions). */
function cueKeys(layer: EmphasisLayer): string[] {
  const keys = cueRoles(layer)?.keys ?? [];
  return [...new Set(keys.filter((key): key is string => key !== null))];
}

export type CaptionEmphasisIntent =
  | { readonly kind: "hero"; readonly index: number }
  | { readonly kind: "join" }
  | { readonly kind: "unjoin" }
  | { readonly kind: "none" }
  | { readonly kind: "auto" };

/**
 * The `setCaptionEmphasis` actions for one gesture on a cue. A hero pick
 * clears the cue's other overrides first: with two overridden heroes the
 * scorer keeps the higher-scoring one, not the latest tap.
 */
export function captionEmphasisChanges(layer: EmphasisLayer, intent: CaptionEmphasisIntent): CaptionEmphasisChange[] {
  const block = cueRoles(layer);
  const keys = cueKeys(layer);
  if (!block || keys.length === 0 || keys.length !== block.keys.length) return [];
  const clear: CaptionEmphasisChange = { keys, value: null };
  const span = heroSpan(block.roles);
  const pick = (index: number, value: CaptionEmphasisOverride): CaptionEmphasisChange[] => {
    const key = block.keys[index];
    return key ? [clear, { keys: [key], value }] : [];
  };
  switch (intent.kind) {
    case "hero":
      return pick(intent.index, "hero");
    case "join":
      return span ? pick(span[0], "pair") : [];
    case "unjoin":
      return span ? pick(span[0], "hero") : [];
    case "none":
      return [{ keys, value: "plain" }];
    case "auto":
      return [clear];
  }
}

/** False when the changes would take the clip past the override cap (the editor refuses them). */
export function captionEmphasisFits(
  overrides: Readonly<Record<string, CaptionEmphasisOverride>> | undefined,
  changes: readonly CaptionEmphasisChange[],
): boolean {
  const next = new Set(Object.keys(overrides ?? {}));
  for (const change of changes) {
    for (const key of change.keys) {
      if (change.value === null) next.delete(key);
      else next.add(key);
    }
  }
  return next.size <= CAPTION_EMPHASIS_OVERRIDE_LIMIT;
}

/**
 * What "Reset" puts back when the caption has been moved, or null when it is where its look puts it. A classic or Dynamic
 * caption is moved when a drag stored a position. A Scene Style is moved when its stored position differs from its template's
 * own anchor line: a drag stores both coordinates, but Top, Center and Bottom store only a Y, so "a stored X" is not the test.
 * Reset clears the stored position (the template's default comes back) and the position chip the scene preset was made with.
 */
export function captionPositionReset(preset: Pick<CaptionPreset, "scene" | "position" | "positionX" | "positionY">): Partial<CaptionPreset> | null {
  if (!preset.scene) return preset.positionX === undefined ? null : { positionX: undefined, positionY: undefined };
  const moved =
    (preset.positionX !== undefined && Math.abs(preset.positionX - 50) >= 0.05) ||
    (preset.positionY !== undefined && Math.abs(preset.positionY - captionSceneDefaultPositionY(preset.scene)) >= 0.05);
  if (!moved) return null;
  return { positionX: undefined, positionY: undefined, position: CAPTION_PRESETS.find((named) => named.id === preset.scene)?.preset.position ?? preset.position };
}

// ─── Customize layout (caption-customize spec section 6) ────────────────────

export type CaptionPanelKind = "classic" | "dynamic" | "scene";

/** One font dropdown: which face it sets and the face the look draws when it is unset (null: the classic font has no default). */
export interface CaptionFontRow {
  /** "text": `fontName`, or `sceneFontName` on a Scene Style, plus uploads in `fontAsset`. "hero": `heroFontName`. */
  readonly id: "text" | "hero";
  readonly label: string;
  /** The style's own face, listed first and tagged "Default"; picking it stores the field as unset. */
  readonly templateFace: CaptionFontName | null;
  /** Brand fonts (uploads) are offered: only the text face takes one. */
  readonly brand: boolean;
}

export type CaptionColourField = "primaryColor" | "highlightColor" | "accentColor" | "outlineColor" | "shadowColor";

/** One colour the Colors section shows: a preset field, or an extra template colour (`sceneColours`). */
export type CaptionColourSlot =
  | { readonly kind: "field"; readonly field: CaptionColourField; readonly label: string }
  | { readonly kind: "extra"; readonly id: string; readonly label: string; readonly fallback: string };

/** An effect row: classic and Dynamic switches, and a Scene Style's three-state Outline and Shadow. */
export type CaptionEffectId = "outline" | "shadow" | "outerOutline" | "backdrop" | "pill" | "glow" | "activeGlow" | "sceneOutline" | "sceneShadow";

/** What a preset's Customize tab shows, section by section; an empty list or null omits the row or section. */
export interface CaptionCustomizeLayout {
  readonly kind: CaptionPanelKind;
  readonly fonts: readonly CaptionFontRow[];
  /** "classic": AA / aa / Aa / None. "scene": Auto / AA / aa / Aa (Auto is the template's own case, `"none"`). */
  readonly caseChoice: "classic" | "scene" | null;
  readonly letterSpacing: boolean;
  readonly emphasisSize: boolean;
  /** The Emphasis row (a hero-drawing Dynamic or Scene Style). */
  readonly emphasis: boolean;
  readonly colours: readonly CaptionColourSlot[];
  /** Effect rows in panel order; a classic Outline row has no swatch (its colour is in Colors). */
  readonly effects: readonly CaptionEffectId[];
  readonly elements: readonly { readonly id: string; readonly label: string }[];
  /** Words on screen, inclusive range; null hides it. */
  readonly words: { readonly min: number; readonly max: number } | null;
  readonly curve: boolean;
  readonly animation: boolean;
}

const field = (field: CaptionColourField, label: string): CaptionColourSlot => ({ kind: "field", field, label });
const SCENE_COLOUR_FIELDS = { primary: "primaryColor", highlight: "highlightColor", accent: "accentColor", shadow: "shadowColor" } as const;

/**
 * The Customize tab of a preset. Classic presets offer everything the classic engine draws; a Dynamic Style what its block
 * draws (no pill, backdrop or second outline); a Scene Style what its capabilities declare, without locked controls. A Scene
 * Style without capabilities yet keeps the controls it always had (size, three colours, emphasis, position, display).
 */
export function captionCustomizeLayout(
  preset: Pick<CaptionPreset, "scene" | "dynamic"> & Partial<Pick<CaptionPreset, "dynamicHidden" | "highlightColor" | "animation">>,
): CaptionCustomizeLayout {
  const scene = captionPanelScene(preset);
  if (preset.scene && scene) {
    const hero = captionPresetHasEmphasis(preset);
    const capabilities = captionSceneCapabilities(preset.scene);
    if (!capabilities) {
      return {
        kind: "scene",
        fonts: [],
        caseChoice: null,
        letterSpacing: false,
        emphasisSize: false,
        emphasis: hero,
        colours: hero
          ? [field("primaryColor", "Text"), field("highlightColor", "Hero"), field("accentColor", "Accent")]
          : [field("primaryColor", "Text"), field("highlightColor", "Accent"), field("accentColor", "Second")],
        effects: [],
        elements: [],
        words: null,
        curve: false,
        animation: false,
      };
    }
    const locked = (lock: Parameters<typeof sceneLocked>[1]) => sceneLocked(capabilities, lock);
    const colours: CaptionColourSlot[] = [];
    for (const slot of ["primary", "highlight", "accent", "shadow"] as const) {
      const label = capabilities.colours[slot];
      if (label) colours.push(field(SCENE_COLOUR_FIELDS[slot], label));
    }
    for (const extra of capabilities.extraColours ?? []) colours.push({ kind: "extra", id: extra.id, label: extra.label, fallback: extra.default });
    return {
      kind: "scene",
      fonts: locked("faces")
        ? []
        : capabilities.faces.map((group) => ({ id: group.id, label: group.label, templateFace: group.faces[0] ?? null, brand: group.id === "text" })),
      caseChoice: locked("case") ? null : "scene",
      letterSpacing: false,
      emphasisSize: false,
      emphasis: hero,
      colours,
      effects: [...(locked("outline") ? [] : (["sceneOutline"] as const)), ...(locked("shadow") ? [] : (["sceneShadow"] as const))],
      elements: capabilities.elements,
      words: locked("words") ? null : (capabilities.words ?? { min: 1, max: 5 }),
      curve: false,
      animation: false,
    };
  }
  const style = captionPanelStyle(preset);
  if (style) {
    const colours = captionPanelColors(style, preset.dynamicHidden);
    const hero = captionPresetHasEmphasis(preset);
    // The gradient switch shows only while the style would draw it (its own hero colour, an unposed motion).
    const elements = captionStyleElements(style).filter(
      (element) =>
        element.id !== "gradient" ||
        preset.highlightColor === undefined ||
        preset.animation === undefined ||
        captionHeroGradient({ highlightColor: preset.highlightColor, animation: preset.animation }, style) !== null,
    );
    return {
      kind: "dynamic",
      fonts: [
        { id: "text", label: "Text font", templateFace: null, brand: true },
        ...(hero ? [{ id: "hero" as const, label: "Hero font", templateFace: style.heroFontName, brand: false }] : []),
      ],
      caseChoice: "classic",
      letterSpacing: false,
      emphasisSize: hero,
      emphasis: hero,
      colours: [
        field("primaryColor", "Text"),
        ...(hero ? [field("highlightColor", "Hero")] : []),
        ...(colours.includes("accent") ? [field("accentColor", "Accent")] : []),
      ],
      effects: ["outline", "shadow", "glow"],
      elements,
      words: { min: 2, max: 5 },
      curve: captionStyleCurves(style),
      animation: true,
    };
  }
  return {
    kind: "classic",
    fonts: [{ id: "text", label: "Font", templateFace: null, brand: true }],
    caseChoice: "classic",
    letterSpacing: true,
    emphasisSize: false,
    emphasis: false,
    colours: [field("primaryColor", "Text"), field("highlightColor", "Active word"), field("outlineColor", "Outline")],
    effects: ["outline", "shadow", "outerOutline", "backdrop", "pill", "glow", "activeGlow"],
    elements: [],
    words: { min: 1, max: 5 },
    curve: false,
    animation: true,
  };
}

/** The colour a slot shows: the preset's value, else what the style draws by default. */
export function captionColourValue(preset: CaptionPreset, slot: CaptionColourSlot): string {
  if (slot.kind === "extra") return preset.sceneColours?.[slot.id] ?? slot.fallback;
  if (slot.field !== "accentColor") return preset[slot.field];
  if (preset.accentColor) return preset.accentColor;
  const scene = captionPanelScene(preset);
  if (scene) return scene.colours.accent;
  return captionPanelStyle(preset)?.accentColor ?? preset.highlightColor;
}

/** `sceneColours` with one extra colour set; the template's own colour is stored as unset, and an empty record as absent. */
export function withSceneColour(colours: CaptionPreset["sceneColours"], id: string, hex: string, fallback: string): CaptionPreset["sceneColours"] {
  const next: Record<string, string> = { ...colours };
  if (hex.toUpperCase() === fallback.toUpperCase()) delete next[id];
  else next[id] = hex;
  return Object.keys(next).length > 0 ? next : undefined;
}

/** A hidden-element list with one element shown or hidden: sorted, unique, absent when nothing is hidden. */
export function withHiddenElement(hidden: readonly string[] | undefined, id: string, shown: boolean): string[] | undefined {
  const next = new Set(hidden ?? []);
  if (shown) next.delete(id);
  else next.add(id);
  const ids = [...next].sort();
  return ids.length > 0 ? ids : undefined;
}

/** Whether an Elements switch is on: a Scene Style hides through `sceneHidden`, a Dynamic Style through `dynamicHidden`. */
export function captionElementShown(preset: Pick<CaptionPreset, "scene" | "sceneHidden" | "dynamicHidden">, id: string): boolean {
  return !(preset.scene ? preset.sceneHidden : preset.dynamicHidden)?.includes(id);
}

/** The preset patch for one Elements switch, on the list the preset's kind reads. */
export function captionElementPatch(preset: Pick<CaptionPreset, "scene" | "sceneHidden" | "dynamicHidden">, id: string, shown: boolean): Partial<CaptionPreset> {
  return preset.scene
    ? { sceneHidden: withHiddenElement(preset.sceneHidden, id, shown) }
    : { dynamicHidden: withHiddenElement(preset.dynamicHidden, id, shown) };
}

/** The value a font dropdown shows: an upload, the chosen face, or the style's own face (null for a classic font). */
export function captionFontRowValue(preset: CaptionPreset, row: CaptionFontRow): { readonly face: CaptionFontName | null; readonly upload: CaptionPreset["fontAsset"] } {
  if (row.id === "hero") return { face: preset.heroFontName ?? row.templateFace, upload: null };
  if (preset.fontAsset) return { face: null, upload: preset.fontAsset };
  if (preset.scene) return { face: preset.sceneFontName ?? row.templateFace, upload: null };
  return { face: preset.fontName, upload: null };
}

/** A font dropdown's choice. */
export type CaptionFontChoice =
  | { readonly kind: "face"; readonly face: CaptionFontName }
  | { readonly kind: "upload"; readonly upload: NonNullable<CaptionPreset["fontAsset"]> };

/**
 * The brand uploads a font row offers: none when the row takes no uploads or the plan has no custom fonts (`requirement` is the
 * upgrade notice), and only fonts that can start a new selection (not deleted, with a file and a measured face).
 */
export function captionFontUploads(library: { readonly fonts: readonly BrandFontChoice[]; readonly requirement: string | null }, brand: boolean): BrandFontChoice[] {
  if (!brand || library.requirement) return [];
  return library.fonts.filter((font) => font.insertable !== false && font.accessUrl !== null && font.face !== null);
}

/** The preset patch for a font choice: the style's own face is stored as unset; an upload replaces a Scene Style's chosen face. */
export function captionFontPatch(preset: Pick<CaptionPreset, "scene">, row: CaptionFontRow, choice: CaptionFontChoice): Partial<CaptionPreset> {
  if (row.id === "hero") {
    if (choice.kind !== "face") return {};
    return { heroFontName: choice.face === row.templateFace ? undefined : choice.face };
  }
  if (preset.scene) {
    if (choice.kind === "upload") return { fontAsset: choice.upload, sceneFontName: undefined };
    return { fontAsset: null, sceneFontName: choice.face === row.templateFace ? undefined : choice.face };
  }
  // A classic or Dynamic upload falls back to Montserrat when its file is missing (as the panel always stored it).
  if (choice.kind === "upload") return { fontName: "Montserrat", fontAsset: choice.upload };
  return { fontName: choice.face, fontAsset: null };
}

// ─── Identity: selected card, header and Reset ───────────────────────────────

/**
 * The catalogue preset the look came from: `presetId` (set when a preset is picked, kept through edits), else the preset
 * whose look is unchanged (a look stored before `presetId`). A `presetId` of another kind (a classic id on a Scene Style)
 * names nothing.
 */
export function captionLookOrigin(preset: CaptionPreset): NamedCaptionPreset | null {
  if (preset.presetId) {
    const named = CAPTION_PRESETS.find((candidate) => candidate.id === preset.presetId);
    if (named && named.preset.scene === preset.scene && named.preset.dynamic === preset.dynamic) return named;
  }
  return matchCaptionPreset(preset) ?? null;
}

/**
 * `preset` with its origin stamped as `presetId` before an edit. A look that never had a card picked in the Studio (the
 * pipeline's default, a brand template) carries no `presetId`; its origin is found only while the look is unchanged, so the
 * first edit would otherwise lose the card, the name and Reset.
 */
export function withLookOrigin(preset: CaptionPreset): CaptionPreset {
  if (preset.presetId) return preset;
  const id = captionLookOrigin(preset)?.id;
  return id && isCaptionCatalogPresetId(id) ? { ...preset, presetId: id } : preset;
}

/** The card the gallery marks as chosen: the look's origin, customised or not. */
export function captionSelectedPresetId(preset: CaptionPreset): string | null {
  return captionLookOrigin(preset)?.id ?? null;
}

/** The Customize header's name: the origin preset's, else the style's (a look built in place, such as a brand's). */
export function captionLookName(preset: CaptionPreset): string {
  const origin = captionLookOrigin(preset);
  if (origin) return origin.name;
  return captionPanelScene(preset)?.name ?? captionPanelStyle(preset)?.name ?? "Custom style";
}

/**
 * What Reset puts back, or null when the look is its origin's: every look field of the origin preset (Scene Elements and
 * colours included), keeping the position, display toggles and emojis (`applyCaptionPresetLook`).
 */
export function captionLookReset(preset: CaptionPreset): CaptionPreset | null {
  const origin = captionLookOrigin(preset);
  if (!origin) return null;
  const reset = applyCaptionPresetLook(preset, origin);
  return captionPresetsEqual({ ...reset, presetId: preset.presetId }, preset) ? null : reset;
}

// ─── Effects: on, off, and back to the origin's look ────────────────────────

/** A new outline's width when the origin draws none. */
export const DEFAULT_OUTLINE_WIDTH = 6;
/** What an unset glow intensity draws (the Studio's style engine and the worker's ASS writer). */
export const RENDERED_GLOW_INTENSITY = 8;
/** A new glow's intensity when the origin draws no glow. */
const NEW_GLOW_INTENSITY = 12;

export type CaptionEffectSwitch = Exclude<CaptionEffectId, "sceneOutline" | "sceneShadow">;

/** Whether an effect row shows its own swatch for `field`: not when that colour is already a slot in Colors (Bulletin's "Plate shadow"). */
export function captionEffectSwatch(layout: Pick<CaptionCustomizeLayout, "colours">, field: CaptionColourField): boolean {
  return !layout.colours.some((slot) => slot.kind === "field" && slot.field === field);
}

/** Whether a switched effect is on. */
export function captionEffectOn(preset: CaptionPreset, id: CaptionEffectSwitch): boolean {
  switch (id) {
    case "outline":
      return preset.outlineWidth > 0;
    case "shadow":
      return preset.shadow !== "none";
    case "outerOutline":
      return !!preset.outerOutlineColor;
    case "backdrop":
      return !!preset.backgroundColor;
    case "pill":
      return !!preset.highlightBoxColor;
    case "glow":
      return !!preset.glowColor;
    case "activeGlow":
      return !!preset.highlightGlowColor;
  }
}

/**
 * The patch for switching an effect on or off. Switching on brings back the origin preset's own values when it draws the
 * effect, so off and on again is no look change (no Reset); an effect the origin lacks starts from the panel's defaults.
 */
export function captionEffectPatch(preset: CaptionPreset, id: CaptionEffectSwitch, on: boolean): Partial<CaptionPreset> {
  const origin = captionLookOrigin(preset)?.preset;
  const originGlows = !!(origin?.glowColor || origin?.highlightGlowColor);
  const glowIntensity = preset.glowIntensity ?? (originGlows ? origin?.glowIntensity : NEW_GLOW_INTENSITY);
  switch (id) {
    case "outline":
      return { outlineWidth: on ? (origin && origin.outlineWidth > 0 ? origin.outlineWidth : DEFAULT_OUTLINE_WIDTH) : 0 };
    case "shadow":
      return { shadow: on ? (origin && origin.shadow !== "none" ? origin.shadow : "soft") : "none" };
    case "outerOutline":
      if (!on) return { outerOutlineColor: undefined, outerOutlineWidth: undefined };
      return origin?.outerOutlineColor
        ? { outerOutlineColor: origin.outerOutlineColor, outerOutlineWidth: origin.outerOutlineWidth }
        : { outerOutlineColor: "#FFFFFF", outerOutlineWidth: preset.outerOutlineWidth ?? 5 };
    case "backdrop":
      if (!on) return { backgroundColor: undefined, backgroundOpacity: undefined };
      return origin?.backgroundColor
        ? { backgroundColor: origin.backgroundColor, backgroundOpacity: origin.backgroundOpacity }
        : { backgroundColor: "#000000", backgroundOpacity: preset.backgroundOpacity ?? 0.6 };
    case "pill":
      if (!on) return { highlightBoxColor: undefined, highlightBoxOpacity: undefined };
      return origin?.highlightBoxColor
        ? { highlightBoxColor: origin.highlightBoxColor, highlightBoxOpacity: origin.highlightBoxOpacity }
        : { highlightBoxColor: "#6C4DFF", highlightBoxOpacity: preset.highlightBoxOpacity ?? 1 };
    // One intensity serves both glows: it is cleared only when the other glow is off too.
    case "glow":
      return on
        ? { glowColor: origin?.glowColor ?? "#FF2BD6", glowIntensity }
        : { glowColor: undefined, ...(preset.highlightGlowColor ? {} : { glowIntensity: undefined }) };
    case "activeGlow":
      return on
        ? { highlightGlowColor: origin?.highlightGlowColor ?? "#22E4FF", glowIntensity }
        : { highlightGlowColor: undefined, ...(preset.glowColor ? {} : { glowIntensity: undefined }) };
  }
}

/** A Scene Style's Outline row: the template's own, off, or a chosen width. */
export type SceneOutlineState = "template" | "off" | "custom";

export function sceneOutlineState(preset: Pick<CaptionPreset, "sceneOutlineWidth">): SceneOutlineState {
  return preset.sceneOutlineWidth === undefined ? "template" : preset.sceneOutlineWidth === 0 ? "off" : "custom";
}

/** Back at "Template", the colour chosen under Custom returns to the origin's (unless Colors owns it). */
export function sceneOutlinePatch(preset: CaptionPreset, layout: Pick<CaptionCustomizeLayout, "colours">, state: SceneOutlineState): Partial<CaptionPreset> {
  if (state === "off") return { sceneOutlineWidth: 0 };
  const origin = captionLookOrigin(preset)?.preset;
  if (state === "custom") return { sceneOutlineWidth: preset.sceneOutlineWidth || origin?.sceneOutlineWidth || DEFAULT_OUTLINE_WIDTH };
  return { sceneOutlineWidth: undefined, ...(origin && captionEffectSwatch(layout, "outlineColor") ? { outlineColor: origin.outlineColor } : {}) };
}

/** A Scene Style's Shadow row: the template's own (unset), or a kind. */
export type SceneShadowState = "template" | NonNullable<CaptionPreset["sceneShadow"]>;

/** Back at "Template", the colour chosen for a custom shadow returns to the origin's (unless Colors owns it). */
export function sceneShadowPatch(preset: CaptionPreset, layout: Pick<CaptionCustomizeLayout, "colours">, state: SceneShadowState): Partial<CaptionPreset> {
  if (state !== "template") return { sceneShadow: state };
  const origin = captionLookOrigin(preset)?.preset;
  return { sceneShadow: undefined, ...(origin && captionEffectSwatch(layout, "shadowColor") ? { shadowColor: origin.shadowColor } : {}) };
}

/**
 * What "Apply to all clips" says when the server refuses. A plan refusal (an uploaded caption font another clip
 * would newly select, on a plan without uploads) opens the upgrade it names and says why nothing changed; any other
 * failure keeps the generic retry.
 */
export function applyAllFailureNotice(failure: BrowserRequestFailure): { upgrade: UpgradePrompt | null; title: string; description: string } {
  const upgrade = upgradePromptFromFailure(failure);
  if (upgrade) {
    return { upgrade, title: "Your plan can't apply this to every clip", description: `${upgrade.headline} No other clip was changed.` };
  }
  return { upgrade: null, title: "Couldn't apply to all clips", description: "The caption style wasn't applied. Try again." };
}
