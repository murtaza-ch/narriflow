import { z } from "zod";
import { type ClipAspectRatio, clipAspectRatioSchema } from "./aspect-ratio";
import { EDIT_RANGE_EPSILON_SEC, FLOAT_SLACK } from "./edit-ranges";

/**
 * Layout vocabulary for OpusClip-style layouts (`.scratch/opus-layout/spec.md`).
 *
 * A clip stores which layouts AI may use per output ratio (preferences,
 * copied from the brand kit) and the few scenes the user pinned by hand
 * (scene edits). Every other scene's layout is chosen by the composition
 * plan from layout evidence, so nothing here stores an AI choice.
 */

/** Canonical order: menus, summaries and toggles all follow it. */
export const LAYOUT_KINDS = [
  "fill",
  "fit",
  "split",
  "three",
  "four",
  "screenshare",
  "gameplay",
] as const;
export const layoutKindSchema = z.enum(LAYOUT_KINDS);
export type LayoutKind = z.infer<typeof layoutKindSchema>;

export const LAYOUT_KIND_LABELS: Record<LayoutKind, string> = {
  fill: "Fill",
  fit: "Fit",
  split: "Split",
  three: "Three",
  four: "Four",
  screenshare: "ScreenShare",
  gameplay: "Gameplay",
};

/** Tiles each layout draws, in tile index order (fable-advice.md §2.3). */
export const LAYOUT_TILE_COUNTS: Record<LayoutKind, number> = {
  fill: 1,
  fit: 1,
  split: 2,
  three: 3,
  four: 4,
  screenshare: 2,
  gameplay: 2,
};

const PORTRAIT_LAYOUT_KINDS: readonly LayoutKind[] = LAYOUT_KINDS;
const OTHER_RATIO_LAYOUT_KINDS: readonly LayoutKind[] = ["fill", "fit"];

/** 9:16 offers all seven layouts; 16:9, 1:1 and 4:5 offer Fill and Fit. */
export function layoutKindsForAspect(
  aspect: ClipAspectRatio,
): readonly LayoutKind[] {
  return aspect === "9:16" ? PORTRAIT_LAYOUT_KINDS : OTHER_RATIO_LAYOUT_KINDS;
}

export const FIT_CROP_RATIOS = ["original", "4:3", "1:1"] as const;
export const fitCropRatioSchema = z.enum(FIT_CROP_RATIOS);
export type FitCropRatio = z.infer<typeof fitCropRatioSchema>;

export const FIT_CROP_RATIO_LABELS: Record<FitCropRatio, string> = {
  original: "Original",
  "4:3": "4:3",
  "1:1": "1:1",
};

const OTHER_RATIO_FIT_CROPS: readonly FitCropRatio[] = ["original", "4:3"];

/** 9:16 offers Original, 4:3 and 1:1; the other ratios offer Original and 4:3. */
export function fitCropRatiosForAspect(
  aspect: ClipAspectRatio,
): readonly FitCropRatio[] {
  return aspect === "9:16" ? FIT_CROP_RATIOS : OTHER_RATIO_FIT_CROPS;
}

export const layoutPreferenceSchema = z.strictObject({
  /** Layouts AI may use for this ratio. At least one stays selected. */
  layouts: z.array(layoutKindSchema).min(1).max(LAYOUT_KINDS.length),
  /** Kept while Fit is unchecked, as OpusClip does. */
  fitCrop: fitCropRatioSchema,
});
export type LayoutPreference = z.infer<typeof layoutPreferenceSchema>;

export type LayoutPreferences = Record<ClipAspectRatio, LayoutPreference>;

export const DEFAULT_LAYOUT_PREFERENCES: LayoutPreferences = {
  "9:16": { layouts: ["fill", "fit", "split", "screenshare", "gameplay"], fitCrop: "original" },
  "16:9": { layouts: ["fill", "fit"], fitCrop: "original" },
  "1:1": { layouts: ["fill", "fit"], fitCrop: "original" },
  "4:5": { layouts: ["fill", "fit"], fitCrop: "original" },
};

function defaultLayoutPreferences(): LayoutPreferences {
  return structuredClone(DEFAULT_LAYOUT_PREFERENCES);
}

/**
 * Why one ratio's preference is invalid, or null. Layouts must be unique,
 * offered for the ratio, and at least one; the Fit crop must be offered too.
 */
export function layoutPreferenceIssue(
  aspect: ClipAspectRatio,
  preference: LayoutPreference,
): string | null {
  if (preference.layouts.length === 0) return "select at least one layout";
  if (new Set(preference.layouts).size !== preference.layouts.length) {
    return "layouts must be unique";
  }
  const offered = layoutKindsForAspect(aspect);
  const unavailable = preference.layouts.find((kind) => !offered.includes(kind));
  if (unavailable) return `${unavailable} is not offered for ${aspect}`;
  if (!fitCropRatiosForAspect(aspect).includes(preference.fitCrop)) {
    return `fit crop ${preference.fitCrop} is not offered for ${aspect}`;
  }
  return null;
}

/** One row per output ratio. The brand kit and the clip store this same shape. */
export const layoutPreferencesSchema = z
  .strictObject({
    "9:16": layoutPreferenceSchema,
    "16:9": layoutPreferenceSchema,
    "1:1": layoutPreferenceSchema,
    "4:5": layoutPreferenceSchema,
  })
  .superRefine((preferences, ctx) => {
    for (const aspect of clipAspectRatioSchema.options) {
      const issue = layoutPreferenceIssue(aspect, preferences[aspect]);
      if (issue) ctx.addIssue({ code: "custom", message: issue, path: [aspect] });
    }
  })
  .default(defaultLayoutPreferences);

/** Closed dropdown summary, e.g. "Fill, Fit, Split", in canonical order. */
export function layoutSummaryLabel(layouts: readonly LayoutKind[]): string {
  return LAYOUT_KINDS.filter((kind) => layouts.includes(kind))
    .map((kind) => LAYOUT_KIND_LABELS[kind])
    .join(", ");
}

/**
 * Checks or unchecks one layout for a ratio. Unchecking the last selected
 * layout, or toggling a layout the ratio does not offer, changes nothing and
 * returns the same object.
 */
export function toggleAllowedLayout(
  preferences: LayoutPreferences,
  aspect: ClipAspectRatio,
  kind: LayoutKind,
): LayoutPreferences {
  if (!layoutKindsForAspect(aspect).includes(kind)) return preferences;
  const current = preferences[aspect];
  const selected = current.layouts.includes(kind);
  if (selected && current.layouts.length === 1) return preferences;
  const layouts = LAYOUT_KINDS.filter((candidate) =>
    candidate === kind ? !selected : current.layouts.includes(candidate),
  );
  return { ...preferences, [aspect]: { ...current, layouts } };
}

/** A source-normalized rectangle: 0..1 against the source frame. */
export const normalizedRectSchema = z
  .strictObject({
    x: z.number().finite().min(0).max(1),
    y: z.number().finite().min(0).max(1),
    w: z.number().finite().gt(0).max(1),
    h: z.number().finite().gt(0).max(1),
  })
  .refine((rect) => rect.x + rect.w <= 1 + 1e-6 && rect.y + rect.h <= 1 + 1e-6, {
    message: "rect must lie inside the frame",
  });
export type NormalizedRect = z.infer<typeof normalizedRectSchema>;

export const SCENE_LAYOUT_EDIT_MIN_DURATION_SEC = 0.075;
export const SCENE_LAYOUT_EDITS_MAX = 128;

/**
 * A scene the user pinned to a layout. Edits attach by edited time, not by
 * scene id: an evidence scene takes the edit that covers its midpoint.
 */
export const sceneLayoutEditSchema = z
  .strictObject({
    id: z.string().min(1).max(100),
    aspectRatio: clipAspectRatioSchema,
    startSec: z.number().finite().min(0),
    endSec: z.number().finite(),
    /** Always concrete: an edit pins the scene. */
    layout: layoutKindSchema,
    /** Per tile, in tile order; null = automatic. A tile with a crop is static. */
    crops: z.array(normalizedRectSchema.nullable()).max(4).optional(),
  })
  .superRefine((edit, ctx) => {
    if (edit.endSec - edit.startSec < SCENE_LAYOUT_EDIT_MIN_DURATION_SEC) {
      ctx.addIssue({
        code: "custom",
        message: `a scene edit lasts at least ${SCENE_LAYOUT_EDIT_MIN_DURATION_SEC} s`,
        path: ["endSec"],
      });
    }
    if (edit.crops && edit.crops.length > LAYOUT_TILE_COUNTS[edit.layout]) {
      ctx.addIssue({
        code: "custom",
        message: `${edit.layout} has ${LAYOUT_TILE_COUNTS[edit.layout]} tile(s)`,
        path: ["crops"],
      });
    }
  });
export type SceneLayoutEdit = z.infer<typeof sceneLayoutEditSchema>;

/** Why a list of scene edits is invalid, or null: ids are unique and edits of one ratio never overlap. */
export function sceneLayoutEditsIssue(
  edits: readonly Pick<SceneLayoutEdit, "id" | "aspectRatio" | "startSec" | "endSec">[],
): string | null {
  if (edits.length > SCENE_LAYOUT_EDITS_MAX) {
    return `at most ${SCENE_LAYOUT_EDITS_MAX} scene edits`;
  }
  if (new Set(edits.map((edit) => edit.id)).size !== edits.length) {
    return "scene edit ids must be unique";
  }
  for (const aspect of clipAspectRatioSchema.options) {
    const sorted = edits
      .filter((edit) => edit.aspectRatio === aspect)
      .sort((left, right) => left.startSec - right.startSec);
    for (const [index, edit] of sorted.entries()) {
      const previous = sorted[index - 1];
      if (previous && edit.startSec < previous.endSec) {
        return `scene edits overlap in ${aspect}`;
      }
    }
  }
  return null;
}

export const sceneLayoutEditsSchema = z
  .array(sceneLayoutEditSchema)
  .max(SCENE_LAYOUT_EDITS_MAX)
  .superRefine((edits, ctx) => {
    const issue = sceneLayoutEditsIssue(edits);
    if (issue) ctx.addIssue({ code: "custom", message: issue });
  });

/** A clip's layout state: AI preferences per ratio plus sparse scene edits. */
export const studioLayoutSchema = z.strictObject({
  preferences: layoutPreferencesSchema,
  scenes: sceneLayoutEditsSchema.default(() => []),
});
export type StudioLayout = z.infer<typeof studioLayoutSchema>;

const hexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** http/https only, matching `assertPublicHttpUrl` at render time. */
const httpUrlSchema = z.url({ protocol: /^https?$/ });

export const STUDIO_BACKGROUND_STYLES = ["blur", "none", "color", "image"] as const;

/** The look of one scene's background: what is drawn behind its tiles, and how the tiles sit on it. */
const backgroundLookFields = {
  style: z.enum(STUDIO_BACKGROUND_STYLES),
  /** Blur amount, 0..100. */
  blur: z.number().int().min(0).max(100),
  color: hexColorSchema.nullable(),
  cornerPct: z.number().finite().min(0).max(50),
  paddingPct: z.number().finite().min(0).max(20),
};
const backgroundLookSchema = z.strictObject(backgroundLookFields);
export type BackgroundLook = z.infer<typeof backgroundLookSchema>;

/** Blur 30, no colour, square tiles with no padding: what a scene shows without a record, and what Reset returns to. */
export const DEFAULT_BACKGROUND_LOOK: BackgroundLook = {
  style: "blur",
  blur: 30,
  color: null,
  cornerPct: 0,
  paddingPct: 0,
};

/**
 * A scene's Background Look, attached like a scene layout edit: by edited time, to the scene that covers its midpoint.
 * "none" is black. The Studio never writes a record equal to the default, and merges touching scenes with an equal
 * look into one record. Unlike a layout edit its only minimum is one step of the timeline's millisecond grid, so a short scene holds its own record.
 */
export const sceneBackgroundSchema = z
  .strictObject({
    id: z.string().min(1).max(100),
    aspectRatio: clipAspectRatioSchema,
    startSec: z.number().finite().min(0),
    endSec: z.number().finite(),
    ...backgroundLookFields,
  })
  .superRefine((record, ctx) => {
    // One step of the timeline's millisecond grid: the shortest range rebasing through cuts keeps.
    if (!(record.endSec - record.startSec >= EDIT_RANGE_EPSILON_SEC - FLOAT_SLACK)) {
      ctx.addIssue({ code: "custom", message: "a scene background lasts at least 1 ms", path: ["endSec"] });
    }
  });
export type SceneBackground = z.infer<typeof sceneBackgroundSchema>;

/**
 * Backgrounds per scene (ADR 0027). `imageUrl` is the one image every scene with the Image style draws.
 */
export const studioBackgroundSchema = z.strictObject({
  imageUrl: httpUrlSchema.nullable().default(null),
  scenes: z
    .array(sceneBackgroundSchema)
    .max(SCENE_LAYOUT_EDITS_MAX)
    .superRefine((records, ctx) => {
      const issue = sceneLayoutEditsIssue(records);
      if (issue) ctx.addIssue({ code: "custom", message: issue });
    })
    .default(() => []),
});
export type StudioBackground = z.infer<typeof studioBackgroundSchema>;

export function defaultStudioBackground(): StudioBackground {
  return { imageUrl: null, scenes: [] };
}

/**
 * The look of the scene covering `startSec`..`endSec` in `aspect`: the record that covers its midpoint, else the
 * default. The plan and the Studio both read a scene's look here.
 */
export function backgroundLookAt(
  background: StudioBackground,
  aspect: ClipAspectRatio,
  startSec: number,
  endSec: number,
): BackgroundLook {
  const midSec = (startSec + endSec) / 2;
  const record = background.scenes.find(
    (candidate) => candidate.aspectRatio === aspect && candidate.startSec <= midSec && midSec < candidate.endSec,
  );
  return record ? backgroundLookOf(record) : DEFAULT_BACKGROUND_LOOK;
}

export function backgroundLookOf(look: BackgroundLook): BackgroundLook {
  return {
    style: look.style,
    blur: look.blur,
    color: look.color,
    cornerPct: look.cornerPct,
    paddingPct: look.paddingPct,
  };
}

export function backgroundLookEqual(left: BackgroundLook, right: BackgroundLook): boolean {
  return (
    left.style === right.style &&
    left.blur === right.blur &&
    left.color === right.color &&
    left.cornerPct === right.cornerPct &&
    left.paddingPct === right.paddingPct
  );
}

export function defaultStudioLayout(): StudioLayout {
  return { preferences: defaultLayoutPreferences(), scenes: [] };
}

/** Field-aware equality for the clip's layout state. */
export function studioLayoutEqual(left: StudioLayout, right: StudioLayout): boolean {
  if (left === right) return true;
  const preferencesEqual = clipAspectRatioSchema.options.every((aspect) => {
    const a = left.preferences[aspect];
    const b = right.preferences[aspect];
    return (
      a.fitCrop === b.fitCrop &&
      a.layouts.length === b.layouts.length &&
      a.layouts.every((kind, index) => kind === b.layouts[index])
    );
  });
  return (
    preferencesEqual &&
    left.scenes.length === right.scenes.length &&
    left.scenes.every((edit, index) => sceneLayoutEditEqual(edit, right.scenes[index]!))
  );
}

function sceneLayoutEditEqual(left: SceneLayoutEdit, right: SceneLayoutEdit): boolean {
  const crops = (edit: SceneLayoutEdit) => edit.crops ?? [];
  const rectEqual = (a: NormalizedRect | null, b: NormalizedRect | null) =>
    a === b || (a !== null && b !== null && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
  return (
    left.id === right.id &&
    left.aspectRatio === right.aspectRatio &&
    left.startSec === right.startSec &&
    left.endSec === right.endSec &&
    left.layout === right.layout &&
    crops(left).length === crops(right).length &&
    crops(left).every((crop, index) => rectEqual(crop, crops(right)[index] ?? null))
  );
}

/** Field-aware equality for the clip background. */
export function studioBackgroundEqual(left: StudioBackground, right: StudioBackground): boolean {
  if (left === right) return true;
  return (
    left.imageUrl === right.imageUrl &&
    left.scenes.length === right.scenes.length &&
    left.scenes.every((record, index) => {
      const other = right.scenes[index]!;
      return (
        record.id === other.id &&
        record.aspectRatio === other.aspectRatio &&
        record.startSec === other.startSec &&
        record.endSec === other.endSec &&
        backgroundLookEqual(record, other)
      );
    })
  );
}
