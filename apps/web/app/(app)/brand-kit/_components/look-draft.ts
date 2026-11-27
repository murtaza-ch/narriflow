import {
  applyBrandColorsToCaption,
  applyCaptionPresetLook,
  brandTitleOrDefault,
  CAPTION_POSITION_Y_DEFAULTS,
  type BrandTemplateSummary,
  type CaptionPreset,
  type BrandTitle,
  type NamedCaptionPreset,
} from "@narriflow/validators";

/**
 * What the look editor writes for a Brand Template: everything the form edits.
 * The template's `accentColor` column is not here: it affects nothing a clip
 * draws, so no control writes it.
 */
export interface LookInput {
  name: string;
  captionPreset: CaptionPreset;
  primaryColor: string;
  secondaryColor: string;
  /** Null is the built-in title default until a title control changes it. */
  title: BrandTitle | null;
}

export interface LookColors {
  primaryColor: string;
  secondaryColor: string;
}

/** A look being edited: a saved look (`templateId`) or a new one from the catalog (`saved` null). */
export interface LookDraft {
  templateId: string | null;
  /** The look as last saved; null for a look that is not saved yet. */
  saved: LookInput | null;
  /**
   * The saved look's `revision` the draft was made from; saving sends it, so a
   * newer save elsewhere is refused instead of undone. A refetch never changes
   * it; only `rebaseLookDraft` after a refused save does. Null for a new look.
   */
  savedRevision: number | null;
  input: LookInput;
}

export function lookInputOf(template: Pick<BrandTemplateSummary, "name" | "captionPreset" | "primaryColor" | "secondaryColor" | "title">): LookInput {
  return {
    name: template.name,
    captionPreset: template.captionPreset,
    primaryColor: template.primaryColor,
    secondaryColor: template.secondaryColor,
    title: template.title ?? null,
  };
}

export function draftOfLook(template: BrandTemplateSummary): LookDraft {
  const input = lookInputOf(template);
  return { templateId: template.id, saved: input, savedRevision: template.revision, input };
}

/** The update a saved look's draft sends: its edits, against the revision it was made from. */
export function lookUpdateOf(draft: LookDraft): LookInput & { expectedRevision: number } {
  if (draft.savedRevision === null) throw new Error("A new look is created, not updated");
  return { ...draft.input, expectedRevision: draft.savedRevision };
}

/**
 * After a save was refused because the look changed elsewhere: the draft keeps
 * its edits on top of the newer look, so Reset shows that look and saving
 * again is a deliberate replace.
 */
export function rebaseLookDraft(draft: LookDraft, latest: BrandTemplateSummary): LookDraft {
  return { ...draft, saved: lookInputOf(latest), savedRevision: latest.revision };
}

/** The look's colours, written into its caption's colour slots too, so the two never disagree. */
export function withLookColors(input: LookInput, colors: LookColors): LookInput {
  return {
    ...input,
    ...colors,
    captionPreset: applyBrandColorsToCaption(input.captionPreset, colors.primaryColor, colors.secondaryColor),
  };
}

/**
 * Switches the look's captions to a catalog entry with the catalog's own
 * replacement helper, which keeps where the captions sit and never carries one
 * style kind's fields onto another, then paints them in `colors`.
 */
export function withCatalogLook(input: LookInput, named: NamedCaptionPreset, colors: LookColors): LookInput {
  return withLookColors({ ...input, captionPreset: applyCaptionPresetLook(input.captionPreset, named) }, colors);
}

/**
 * Top, Center or Bottom always moves the captions up or down: it drops a
 * stored line (a drag, or the preview's Fix), which would otherwise win over
 * the chip, and keeps the horizontal anchor. A Scene Style keeps its line in
 * `positionY`, so it gets the chip's line there, as in the Studio's caption panel.
 */
export function withCaptionPosition(preset: CaptionPreset, position: CaptionPreset["position"]): CaptionPreset {
  return { ...preset, position, positionY: preset.scene ? CAPTION_POSITION_Y_DEFAULTS[position] : undefined };
}

/** A new, unsaved look from a catalog entry in the brand's colours. */
export function draftFromCatalog(named: NamedCaptionPreset, colors: LookColors): LookDraft {
  return {
    templateId: null,
    saved: null,
    savedRevision: null,
    input: withLookColors({ name: named.name, captionPreset: named.preset, ...colors, title: null }, colors),
  };
}

/** Key order and the null title default do not count as a change. */
function canonical(input: LookInput): string {
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, sorted(item)]))
        : value;
  return JSON.stringify(sorted({ ...input, name: input.name.trim(), title: brandTitleOrDefault(input.title) }));
}

export function lookInputsEqual(a: LookInput, b: LookInput): boolean {
  return canonical(a) === canonical(b);
}

/** A new look always has something to save; a saved one only once it differs. */
export function isLookDraftDirty(draft: LookDraft | null): boolean {
  if (!draft) return false;
  return draft.saved === null || !lookInputsEqual(draft.saved, draft.input);
}

/** "Save as new look" names its copy apart from the looks already there: `Name 2`, `Name 3`, … */
export function nameForNewLook(name: string, taken: readonly string[]): string {
  const base = name.trim() || "Untitled look";
  const names = new Set(taken.map((item) => item.trim().toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base.slice(0, 56)} ${index}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
}
