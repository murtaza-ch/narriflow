import { z } from "zod";

import {
  CAPTION_EMPHASIS_OVERRIDE_LIMIT,
  CLIP_EMPHASIS_WORD_MAX_LENGTH,
  CLIP_EMPHASIS_WORDS_LIMIT,
  captionEmphasisOverrideSchema,
  captionWordKeySchema,
} from "./caption-emphasis";
import { CAPTION_EMOJI_LIMIT, captionEmojiRefSchema } from "./caption-emojis";
import { captionPresetsEqual, captionPresetSchema } from "./caption-preset";
import { joinTranscriptWords } from "./text-script";
import {
  buildClipCutPlan,
  deletedRangesSchema,
  editedToSource,
  isSourceTimeDeleted,
  normalizeDeletedRanges,
  roundMs,
  sourceRangeSchema,
  sourceRangeToEdited,
  sourceToEdited,
  subtractDeletedRange,
  type ClipWindow,
  type EditedTimeMap,
  type SourceRange,
} from "./edit-ranges";
import {
  MEDIA_OVERLAY_LIMITS,
  MUSIC_BLOCK_MIN_DURATION_SEC,
  mediaOverlayLastsLongEnough,
  mostSimultaneousMediaOverlays,
  studioEditsEqual,
  studioEditsSchema,
  replaceCaptionEmojis,
  withCaptionEmojis,
  withCaptionEmphasis,
  type StudioEdits,
  type StudioMediaOverlay,
  type StudioMusicBlock,
  type StudioSfxPlacement,
} from "./studio-edits";
import type { StudioTextLayer } from "./text-layer";
import { MOTION_GRAPHIC_MIN_SEC, type StudioMotionGraphic } from "./motion-graphic";
import {
  SCENE_LAYOUT_EDIT_MIN_DURATION_SEC,
} from "./scene-layout";
import {
  transcriptSlicesEqual,
  transcriptUtteranceSchema,
} from "./transcript";
import {
  censorSegmentSchema,
  mediaMotionSchema,
  sceneBlockSchema,
  sceneBlocksEqual,
  sceneContentSchema,
  sceneDurationIssue,
	sceneMotionSchema,
  sortSceneBlocks,
  timedEditsEqual,
  TIMED_EDIT_LIMITS,
  type SceneBlock,
  type CensorSegment,
  type MediaMotion,
} from "./timed-edits";

// The single editor document (vizard-parity.md Phase A step 2): everything the
// studio can mutate lives in one value so undo/redo, reset, and the atomic
// save contract all operate on one shape instead of four independently-PATCHed
// fragments. Clip boundaries are part of the document so in-studio trim
// (Phase B step 13) becomes just another undoable mutation.

export const EDITOR_DOCUMENT_VERSION = 1 as const;

/** The refusal when a clip's Scene Blocks add more than `TIMED_EDIT_LIMITS.addedScenesDurationSec`. */
export const ADDED_SCENES_CAP_MESSAGE = "Added scenes can total up to 2:00.";

/** Seconds of Scene Blocks a clip can still take under the added-scenes cap (never below zero). */
export function addedScenesRoomSec(sceneBlocks: readonly { durationSec: number }[]): number {
  return Math.max(0, TIMED_EDIT_LIMITS.addedScenesDurationSec - sceneBlocks.reduce((sum, scene) => sum + scene.durationSec, 0));
}

export const editorDocumentSchema = z
  .strictObject({
    version: z.literal(EDITOR_DOCUMENT_VERSION),
    clipStartSec: z.number().nonnegative(),
    clipEndSec: z.number().nonnegative(),
    captionPreset: captionPresetSchema,
    transcriptSlice: z.array(transcriptUtteranceSchema),
    studioEdits: studioEditsSchema,
    brollUrl: z.string().url().nullable().default(null),
    deletedRanges: deletedRangesSchema,
		sceneBlocks: z.array(sceneBlockSchema).max(TIMED_EDIT_LIMITS.sceneBlocks).default([]),
		censorSegments: z.array(censorSegmentSchema).max(TIMED_EDIT_LIMITS.censorSegments).default([]),
		mediaMotions: z.array(mediaMotionSchema).max(TIMED_EDIT_LIMITS.mediaMotions).default([]),
    /**
     * Clip Emphasis Words (`Clip.emphasisWords`): words or 2-word units the
     * clip selection call marked for emphasis, checked against the clip's
     * transcript when the clip was created. Dynamic caption roles favour
     * them. Set only at creation: editor saves keep the stored value. Absent
     * for clips without them.
     */
    emphasisWords: z.array(z.string().min(1).max(CLIP_EMPHASIS_WORD_MAX_LENGTH)).max(CLIP_EMPHASIS_WORDS_LIMIT).optional(),
  })
  .refine((doc) => doc.clipEndSec > doc.clipStartSec, {
    message: "clipEndSec must be greater than clipStartSec",
  })
  .superRefine((doc, context) => {
    const unique = (values: readonly { id: string }[], path: string) => {
      if (new Set(values.map((value) => value.id)).size !== values.length) {
        context.addIssue({ code: "custom", path: [path], message: "ids must be unique" });
      }
    };
    unique(doc.sceneBlocks, "sceneBlocks");
    unique(doc.censorSegments, "censorSegments");
    unique(doc.mediaMotions, "mediaMotions");

    const blocks = sortSceneBlocks(doc.sceneBlocks);
    let insertedBeforeSec = 0;
    const editedTimeMap = buildClipCutPlan(doc.deletedRanges, {
      startSec: doc.clipStartSec,
      endSec: doc.clipEndSec,
    }).map;
    const sourceDurationSec = editedTimeMap.editedDurationSec;
    doc.studioEdits.layout.scenes.forEach((edit, index) => {
      if (edit.endSec > sourceDurationSec + 0.001) {
        context.addIssue({
          code: "custom",
          path: ["studioEdits", "layout", "scenes", index, "endSec"],
          message: "scene layout is outside the edited source timeline",
        });
      }
    });
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index]!;
      const previous = blocks[index - 1];
      if (previous && block.anchorSec < previous.anchorSec + previous.durationSec) {
        context.addIssue({ code: "custom", path: ["sceneBlocks", index, "anchorSec"], message: "scene blocks cannot overlap" });
      }
      if (block.anchorSec < insertedBeforeSec || block.anchorSec > sourceDurationSec + insertedBeforeSec) {
        context.addIssue({ code: "custom", path: ["sceneBlocks", index, "anchorSec"], message: "scene anchor is outside the edited timeline" });
      }
      insertedBeforeSec += block.durationSec;
    }

    const sceneIds = new Set(doc.sceneBlocks.map((scene) => scene.id));
    const motionTargetKey = (motion: MediaMotion) =>
      motion.target.kind === "broll"
        ? "broll"
        : `scene:${motion.target.sceneBlockId}`;
    if (
      new Set(doc.mediaMotions.map(motionTargetKey)).size !==
      doc.mediaMotions.length
    ) {
      context.addIssue({
        code: "custom",
        path: ["mediaMotions"],
        message: "a media target can have only one motion",
      });
    }
    const animatedMotions = doc.mediaMotions.filter(
      (motion) =>
        motion.enabled &&
        (motion.entrance !== "none" || motion.exit !== "none"),
    );
    if (animatedMotions.length > TIMED_EDIT_LIMITS.animatedMedia) {
      context.addIssue({
        code: "custom",
        path: ["mediaMotions"],
        message: `no more than ${TIMED_EDIT_LIMITS.animatedMedia} media targets may be animated`,
      });
    }
    const simultaneousMotionCount = animatedMotions.reduce(
      (maximum, candidate) =>
        Math.max(
          maximum,
          animatedMotions.filter(
            (motion) =>
              motion.startSec <= candidate.startSec &&
              motion.endSec > candidate.startSec,
          ).length,
        ),
      0,
    );
    if (simultaneousMotionCount > TIMED_EDIT_LIMITS.simultaneousAnimatedLayers) {
      context.addIssue({
        code: "custom",
        path: ["mediaMotions"],
        message: `no more than ${TIMED_EDIT_LIMITS.simultaneousAnimatedLayers} media motions may overlap`,
      });
    }
    doc.censorSegments.forEach((segment, index) => {
      if (segment.sourceStartSec < doc.clipStartSec || segment.sourceEndSec > doc.clipEndSec) {
        context.addIssue({ code: "custom", path: ["censorSegments", index], message: "censor segment is outside the clip source window" });
      }
    });
    const addedScenesDurationSec = doc.sceneBlocks.reduce((sum, scene) => sum + scene.durationSec, 0);
    if (addedScenesDurationSec > TIMED_EDIT_LIMITS.addedScenesDurationSec + 0.001) {
      context.addIssue({ code: "custom", path: ["sceneBlocks"], message: ADDED_SCENES_CAP_MESSAGE });
    }
    const totalEditedDurationSec = sourceDurationSec + addedScenesDurationSec;
    doc.mediaMotions.forEach((motion, index) => {
      if (motion.target.kind === "scene_block" && !sceneIds.has(motion.target.sceneBlockId)) {
        context.addIssue({ code: "custom", path: ["mediaMotions", index, "target"], message: "scene block target does not exist" });
      }
      if (motion.endSec > totalEditedDurationSec) {
        context.addIssue({ code: "custom", path: ["mediaMotions", index], message: "media motion is outside the edited timeline" });
      }
    });
    if (new TextEncoder().encode(JSON.stringify(doc)).byteLength > TIMED_EDIT_LIMITS.documentBytes) {
      context.addIssue({ code: "custom", message: "editor document exceeds the maximum encoded size" });
    }
  });

function validatedTimedMutation(current: EditorDocument, candidate: EditorDocument): EditorDocument {
  const parsed = editorDocumentSchema.safeParse(candidate);
  return parsed.success ? parsed.data : current;
}

export type EditorDocument = z.infer<typeof editorDocumentSchema>;

export function editorDocumentUsesMotion(document: EditorDocument): boolean {
  return (
    document.studioEdits.transition.type !== "none" ||
    document.sceneBlocks.some(
      (scene) =>
        scene.motion.entrance !== "none" || scene.motion.exit !== "none",
    ) ||
    document.mediaMotions.some(
      (motion) =>
        motion.enabled &&
        (motion.entrance !== "none" || motion.exit !== "none"),
    )
  );
}

/**
 * Optimistic-concurrency save envelope: the client sends the revision it
 * loaded (`baseRevision`) with the full document; the server accepts only if
 * the stored revision still matches, then increments.
 */
export const saveEditorDocumentSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  document: editorDocumentSchema,
});

export type SaveEditorDocument = z.infer<typeof saveEditorDocumentSchema>;

/** Body for POST .../editor/reset (Reset-to-original, Phase A step 4). */
export const resetEditorDocumentSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
});

export type ResetEditorDocument = z.infer<typeof resetEditorDocumentSchema>;

export const editorActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("setCaptionPreset"), captionPreset: captionPresetSchema }),
  z.object({
    type: z.literal("setTranscriptSlice"),
    transcriptSlice: z.array(transcriptUtteranceSchema),
  }),
  z.object({
    type: z.literal("updateWordText"),
    utteranceIndex: z.number().int().nonnegative(),
    wordIndex: z.number().int().nonnegative(),
    text: z.string().trim().min(1),
  }),
  z.object({ type: z.literal("setStudioEdits"), studioEdits: studioEditsSchema }),
  /** Caption emphasis overrides by Word Key; `value: null` clears them (spec section 7). */
  z.strictObject({
    type: z.literal("setCaptionEmphasis"),
    keys: z.array(captionWordKeySchema).min(1).max(CAPTION_EMPHASIS_OVERRIDE_LIMIT),
    value: captionEmphasisOverrideSchema.nullable(),
  }),
  /** Caption Emojis by Word Key; a null entry removes that emoji. */
  z.strictObject({
    type: z.literal("setCaptionEmojis"),
    entries: z
      .record(captionWordKeySchema, captionEmojiRefSchema.nullable())
      .refine((entries) => {
        const count = Object.keys(entries).length;
        return count >= 1 && count <= CAPTION_EMOJI_LIMIT;
      }, { message: `between 1 and ${CAPTION_EMOJI_LIMIT} entries` }),
  }),
  /** All Caption Emojis at once (AI regenerate, Remove all); `{}` removes every emoji. */
  z.strictObject({
    type: z.literal("replaceCaptionEmojis"),
    value: z
      .record(captionWordKeySchema, captionEmojiRefSchema)
      .refine((value) => Object.keys(value).length <= CAPTION_EMOJI_LIMIT, { message: `at most ${CAPTION_EMOJI_LIMIT} caption emojis` }),
  }),
  z.object({ type: z.literal("setBrollUrl"), brollUrl: z.string().url().nullable() }),
  z.object({ type: z.literal("deleteRange"), range: sourceRangeSchema }),
  z.object({ type: z.literal("revertRange"), range: sourceRangeSchema }),
  z.object({ type: z.literal("setDeletedRanges"), ranges: deletedRangesSchema }),
  z.object({ type: z.literal("setClipBoundaries"), startSec: z.number().nonnegative(), endSec: z.number().nonnegative() }),
  z.object({
    type: z.literal("trimClip"),
    startSec: z.number().nonnegative(),
    endSec: z.number().nonnegative(),
    transcriptSlice: z.array(transcriptUtteranceSchema),
  }),
  z.object({ type: z.literal("reset"), original: editorDocumentSchema }),
  z.strictObject({ type: z.literal("insertSceneBlock"), scene: sceneBlockSchema }),
  z.strictObject({ type: z.literal("moveSceneBlock"), id: z.string().uuid(), anchorSec: z.number().finite().nonnegative() }),
  z.strictObject({ type: z.literal("trimSceneBlock"), id: z.string().uuid(), durationSec: z.number().finite().min(0.1).max(120) }),
  z.strictObject({ type: z.literal("duplicateSceneBlock"), id: z.string().uuid(), duplicateId: z.string().uuid() }),
	z.strictObject({ type: z.literal("replaceSceneBlock"), id: z.string().uuid(), content: sceneContentSchema, durationSec: z.number().finite().min(0.1).max(120).optional() }),
	z.strictObject({ type: z.literal("updateSceneMotion"), id: z.string().uuid(), motion: sceneMotionSchema }),
  z.strictObject({ type: z.literal("deleteSceneBlock"), id: z.string().uuid() }),
  z.strictObject({ type: z.literal("insertCensorSegment"), segment: censorSegmentSchema }),
  z.strictObject({
    type: z.literal("setCensorSegments"),
    segments: z.array(censorSegmentSchema).max(TIMED_EDIT_LIMITS.censorSegments),
  }),
  z.strictObject({ type: z.literal("updateCensorSegment"), id: z.string().uuid(), segment: censorSegmentSchema }),
  z.strictObject({ type: z.literal("removeCensorSegment"), id: z.string().uuid() }),
  z.strictObject({ type: z.literal("setCensorSegmentEnabled"), id: z.string().uuid(), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("insertMediaMotion"), motion: mediaMotionSchema }),
  z.strictObject({ type: z.literal("updateMediaMotion"), id: z.string().uuid(), motion: mediaMotionSchema }),
  z.strictObject({ type: z.literal("removeMediaMotion"), id: z.string().uuid() }),
  z.strictObject({ type: z.literal("setMediaMotionEnabled"), id: z.string().uuid(), enabled: z.boolean() }),
]);

export type EditorAction = z.infer<typeof editorActionSchema>;

function documentWindow(doc: EditorDocument) {
  return { startSec: doc.clipStartSec, endSec: doc.clipEndSec };
}

function arraysEqual<T>(
  left: readonly T[],
  right: readonly T[],
  itemEqual: (left: T, right: T) => boolean,
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  return left.every((item, index) => itemEqual(item, right[index]!));
}

/** Compares deleted footage by its normalized domain meaning. */
export function deletedRangesEqual(
  left: readonly SourceRange[],
  right: readonly SourceRange[],
  window: ClipWindow,
): boolean {
  if (left === right) return true;
  const normalizedLeft = normalizeDeletedRanges([...left], window);
  const normalizedRight = normalizeDeletedRanges([...right], window);
  return arraysEqual(
    normalizedLeft,
    normalizedRight,
    (a, b) => a.startSec === b.startSec && a.endSec === b.endSec,
  );
}

/**
 * The shared typed equality policy for canonical Clip Editor Documents.
 * Callers must validate and canonicalize untrusted or stored values first.
 */
export function editorDocumentsEqual(
  left: EditorDocument,
  right: EditorDocument,
): boolean {
  if (left === right) return true;
  if (
    left.clipStartSec !== right.clipStartSec ||
    left.clipEndSec !== right.clipEndSec ||
    left.brollUrl !== right.brollUrl
  ) {
    return false;
  }
  const window = documentWindow(left);
  return (
    captionPresetsEqual(left.captionPreset, right.captionPreset) &&
    studioEditsEqual(left.studioEdits, right.studioEdits) &&
    deletedRangesEqual(left.deletedRanges, right.deletedRanges, window) &&
    transcriptSlicesEqual(left.transcriptSlice, right.transcriptSlice)
    && sceneBlocksEqual(left.sceneBlocks, right.sceneBlocks)
    && timedEditsEqual(left.censorSegments, right.censorSegments)
    && timedEditsEqual(left.mediaMotions, right.mediaMotions)
  );
}

function removeSceneBlock(blocks: readonly SceneBlock[], id: string) {
  const removed = blocks.find((block) => block.id === id);
  if (!removed) return null;
  return {
    removed,
    blocks: sortSceneBlocks(blocks
      .filter((block) => block.id !== id)
      .map((block) => block.anchorSec > removed.anchorSec
        ? { ...block, anchorSec: block.anchorSec - removed.durationSec }
        : block)),
  };
}

function insertSceneBlock(blocks: readonly SceneBlock[], scene: SceneBlock) {
  if (blocks.some((block) => block.id === scene.id)) return null;
  if (blocks.some((block) => scene.anchorSec > block.anchorSec && scene.anchorSec < block.anchorSec + block.durationSec)) return null;
  return sortSceneBlocks([
    ...blocks.map((block) => block.anchorSec >= scene.anchorSec
      ? { ...block, anchorSec: block.anchorSec + scene.durationSec }
      : block),
    scene,
  ]);
}

// ─── Text-layer ripple (Phase B hardening, fix 2) ──────────────────────────
//
// `studioEdits.textLayers[i].startSec`/`endSec` are captured in EDITED-
// timeline seconds at creation time (see video-preview.tsx, which compares
// them directly against the playback clock's own edited time). A delete or
// revert BEFORE a layer shifts every kept frame after it — the layer's
// underlying footage moves, but nothing previously rebased the layer's own
// timing to follow, so the preview compared stale edited seconds against a
// timeline that had already shifted under it (and the worker's own burn-in
// clamp masked the symptom at render time instead of fixing it at the
// source). Doing this in the REDUCER — not a component effect — is what
// makes it undoable: every `EditorDocument` in history already carries its
// own consistent (window, deletedRanges, textLayers) triple, so undo/redo
// simply swap back to a snapshot where the rebase was already correct for
// that state, no separate replay needed.
//
// A layer whose entire window collapses inside a brand-new cut has nowhere
// non-destructive to go: dropping it would silently delete user content as
// a side effect of an unrelated edit, so instead it CLAMPS to a minimum
// visible duration at the nearest kept instant (Vizard's own editor keeps a
// repositioned overlay on screen rather than deleting it out from under the
// user). 0.5s is long enough to read as an intentional cue, short enough
// that a clamped sliver can't meaningfully crowd out a neighboring one.
const REBASED_TEXT_LAYER_MIN_DURATION_SEC = 0.5;

/**
 * Rebases every body text layer's `startSec`/`endSec` from `oldMap`'s edited
 * timeline to `newMap`'s, via the one legitimate path (edited → absolute
 * source → edited): each timestamp is resolved to the absolute source
 * second it always meant, then re-projected onto the NEW edited timeline —
 * so a layer keeps pointing at the same underlying footage regardless of
 * what shifted around it. A title (`role: "title"`) is pinned to the clip
 * instead: it keeps its edited-time start, and only its end is clamped to
 * the new duration while it still touches the clip. Returns the input array unchanged (same reference) when nothing
 * actually moves, so the no-op guards in `applyEditorAction`'s callers keep
 * working.
 */
function rebaseTextLayers(
  layers: StudioTextLayer[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioTextLayer[] {
  if (layers.length === 0) return layers;
  const newDurationSec = newMap.editedDurationSec;

  let changed = false;
  const rebased = layers.map((layer) => {
    if (layer.role === "title") {
      // A title is pinned to the clip: it keeps its start. While it still touches the clip only its end is
      // clamped to the new duration (no floor, open ends stay open); one that no longer touches the clip is
      // left exactly as it is (the plan skips its empty range, and extending the clip brings it back).
      if (layer.startSec >= newDurationSec || layer.endSec == null || layer.endSec <= newDurationSec) return layer;
      changed = true;
      return { ...layer, endSec: newDurationSec };
    }
    let nextStart = Math.min(newDurationSec, sourceToEdited(newMap, editedToSource(oldMap, layer.startSec)));

    let nextEnd = layer.endSec;
    if (layer.endSec != null) {
      nextEnd = Math.min(newDurationSec, sourceToEdited(newMap, editedToSource(oldMap, layer.endSec)));

      // Collapsed entirely inside a new cut (or just squeezed too thin by
      // one) — clamp to the minimum floor, pulling the start back first if
      // there isn't enough room ahead of it.
      if (nextEnd - nextStart < REBASED_TEXT_LAYER_MIN_DURATION_SEC) {
        nextEnd = Math.min(newDurationSec, nextStart + REBASED_TEXT_LAYER_MIN_DURATION_SEC);
        nextStart = Math.max(0, nextEnd - REBASED_TEXT_LAYER_MIN_DURATION_SEC);
      }
    }

    if (nextStart === layer.startSec && nextEnd === layer.endSec) return layer;
    changed = true;
    return { ...layer, startSec: nextStart, endSec: nextEnd };
  });

  return changed ? rebased : layers;
}

/**
 * Edited → source seconds for the EXCLUSIVE end of a half-open edited range. Same as
 * `editedToSource`, except an instant exactly on a cut maps to the end of the kept segment before
 * it (left affinity), so a range ending at a cut never claims footage after the cut.
 */
function editedEndToSource(map: EditedTimeMap, editedSec: number): number {
  for (let i = 0; i < map.segments.length - 1; i += 1) {
    const segment = map.segments[i]!;
    const length = segment.sourceEndSec - segment.sourceStartSec;
    if (Math.abs(editedSec - (segment.editedStartSec + length)) < 1e-9) return segment.sourceEndSec;
  }
  return editedToSource(map, editedSec);
}

/** Seconds of source footage in `[startSec, endSec)` that the map's kept segments play. */
function keptSourceSec(map: EditedTimeMap, startSec: number, endSec: number): number {
  let kept = 0;
  for (const segment of map.segments) {
    kept += Math.max(0, Math.min(endSec, segment.sourceEndSec) - Math.max(startSec, segment.sourceStartSec));
  }
  return kept;
}

/**
 * Rebases every Motion Graphic's `startSec`/`endSec` through edited → absolute source → edited, so a
 * graphic stays on the footage it was laid over, clamped to the clip. A graphic whose footage is
 * entirely removed (cut, or trimmed out of the clip) is dropped, like an SFX placement; one that is
 * partly cut shrinks, but never below `MOTION_GRAPHIC_MIN_SEC`: it extends forward, then back,
 * inside the clip. The exclusive end maps with left affinity (`editedEndToSource`), so a graphic
 * ending exactly at a cut is not stretched when the cut is reverted. Returns `graphics` itself when
 * nothing moves.
 */
function rebaseMotionGraphics(
  graphics: StudioMotionGraphic[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioMotionGraphic[] {
  if (graphics.length === 0) return graphics;
  const newDurationSec = newMap.editedDurationSec;

  let changed = false;
  const rebased: StudioMotionGraphic[] = [];
  for (const graphic of graphics) {
    const sourceStartSec = editedToSource(oldMap, graphic.startSec);
    const sourceEndSec = editedEndToSource(oldMap, graphic.endSec);
    const edited = sourceRangeToEdited(newMap, {
      startSec: Math.max(newMap.clipStartSec, sourceStartSec),
      endSec: Math.min(newMap.clipEndSec, sourceEndSec),
    });
    if (!edited) {
      changed = true;
      continue;
    }
    let nextStart = Math.min(newDurationSec, edited.startSec);
    let nextEnd = Math.min(newDurationSec, edited.endSec);
    // A partly cut graphic keeps at least MOTION_GRAPHIC_MIN_SEC (clamped to the clip); an uncut
    // graphic keeps its own length, even when it was already shorter.
    // "Cut" means footage under the graphic was removed (by a cut or a trim), measured on the source
    // timeline, so millisecond rounding of the mapped endpoints never reads as a cut.
    const wasCut = keptSourceSec(newMap, sourceStartSec, sourceEndSec) < keptSourceSec(oldMap, sourceStartSec, sourceEndSec) - 0.0005;
    if (wasCut && nextEnd - nextStart < MOTION_GRAPHIC_MIN_SEC) {
      nextEnd = Math.min(newDurationSec, nextStart + MOTION_GRAPHIC_MIN_SEC);
      nextStart = Math.max(0, nextEnd - MOTION_GRAPHIC_MIN_SEC);
    }
    if (!(nextEnd > nextStart)) {
      changed = true;
      continue;
    }
    if (nextStart === graphic.startSec && nextEnd === graphic.endSec) {
      rebased.push(graphic);
      continue;
    }
    changed = true;
    rebased.push({ ...graphic, startSec: nextStart, endSec: nextEnd });
  }
  return changed ? rebased : graphics;
}

/**
 * Rebases every SFX placement's `startSec` (vizard-parity.md "Music/SFX
 * library" — H2 fix: `studioEdits.sfx[]` is edited-timeline seconds exactly
 * like `textLayers[].startSec`, but `rebaseStudioEdits` used to only rebase
 * text layers, leaving every SFX placement pointing at the wrong instant
 * after a delete/revert/boundary change shifted the edited timeline under
 * it). Same edited -> absolute source -> edited path as `rebaseTextLayers`
 * (via the same `oldMap`/`newMap`), but a one-shot SFX placement has no
 * `[startSec, endSec]` window to clamp into like a text layer does — it's a
 * single instant — so a placement whose source instant now falls inside a
 * deleted range (or otherwise outside the clip window) is DROPPED rather
 * than pulled forward onto the nearest kept frame: relocating a sound
 * effect to play at some other point in the clip is more surprising to the
 * user than the placement simply disappearing, matching what deleting the
 * underlying footage does to any other timed overlay. Returns the input
 * array unchanged (same reference) when nothing moves and nothing drops, so
 * the no-op guards in `applyEditorAction`'s callers keep working.
 */
function rebaseSfxPlacements(
  placements: StudioSfxPlacement[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioSfxPlacement[] {
  if (placements.length === 0) return placements;
  const newDurationSec = newMap.editedDurationSec;

  let changed = false;
  const rebased: StudioSfxPlacement[] = [];
  for (const placement of placements) {
    const sourceStartSec = editedToSource(oldMap, placement.startSec);

    if (isSourceTimeDeleted(newMap, sourceStartSec)) {
      changed = true;
      continue;
    }

    const nextStart = Math.min(newDurationSec, sourceToEdited(newMap, sourceStartSec));
    if (nextStart === placement.startSec) {
      rebased.push(placement);
      continue;
    }
    changed = true;
    rebased.push({ ...placement, startSec: nextStart });
  }

  return changed ? rebased : placements;
}

/**
 * Rebases every Music Block's `startSec` and `endSec` (when not null) through
 * edited -> absolute source -> edited, like `rebaseTextLayers`, so a block
 * stays on the footage it was laid over. `sourceStartSec` (the in-point
 * inside the track) never changes, and `endSec: null` stays "until the clip
 * ends". A block squeezed under `MUSIC_BLOCK_MIN_DURATION_SEC` is dropped
 * (an edit never silently stretches a block). A block that would overlap the
 * previous kept block is clamped to start at that block's end, and dropped
 * if too little is left. Returns the input array (same reference) when
 * nothing moves.
 */
function rebaseMusicBlocks(
  blocks: StudioMusicBlock[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioMusicBlock[] {
  if (blocks.length === 0) return blocks;
  const newDurationSec = newMap.editedDurationSec;

  let changed = false;
  const rebased: StudioMusicBlock[] = [];
  let previousEndSec = 0;
  for (const block of blocks) {
    let nextStart = Math.min(
      newDurationSec,
      sourceToEdited(newMap, editedToSource(oldMap, block.startSec)),
    );
    let nextEnd = block.endSec;
    if (block.endSec !== null) {
      nextEnd = Math.min(
        newDurationSec,
        sourceToEdited(newMap, editedToSource(oldMap, block.endSec)),
      );
    }
    nextStart = Math.max(nextStart, previousEndSec);

    const effectiveEnd = nextEnd ?? newDurationSec;
    if (effectiveEnd - nextStart < MUSIC_BLOCK_MIN_DURATION_SEC) {
      changed = true;
      continue;
    }
    previousEndSec = effectiveEnd;

    if (nextStart === block.startSec && nextEnd === block.endSec) {
      rebased.push(block);
      continue;
    }
    changed = true;
    rebased.push({ ...block, startSec: nextStart, endSec: nextEnd });
  }
  return changed ? rebased : blocks;
}

/**
 * Rebases every Media Overlay through edited → absolute source → edited, like a Motion Graphic: the
 * range is clamped to what remains and the overlay is dropped when less than
 * `MEDIA_OVERLAY_LIMITS.minDurationSec` is left. One timing rule for every kind (plan D4): when the
 * edit removes the overlay's head, `sourceStartSec` advances by the overlay time removed before the
 * new start; a cut inside the overlay only shortens it, and an overlay that only moves keeps its
 * `sourceStartSec`. An overlay whose advanced `sourceStartSec` would pass
 * `MEDIA_OVERLAY_LIMITS.maxSourceStartSec` is dropped rather than clamped. The result never has more overlays at one instant than the schema allows: the
 * later one in document order is dropped. Returns `overlays` itself when nothing changes.
 */
function rebaseMediaOverlays(
  overlays: StudioMediaOverlay[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioMediaOverlay[] {
  if (overlays.length === 0) return overlays;
  const newDurationSec = newMap.editedDurationSec;

  let changed = false;
  const rebased: StudioMediaOverlay[] = [];
  for (const overlay of overlays) {
    const sourceStartSec = editedToSource(oldMap, overlay.startSec);
    const sourceEndSec = editedEndToSource(oldMap, overlay.endSec);
    const edited = sourceRangeToEdited(newMap, {
      startSec: Math.max(newMap.clipStartSec, sourceStartSec),
      endSec: Math.min(newMap.clipEndSec, sourceEndSec),
    });
    const nextStart = edited ? Math.min(newDurationSec, edited.startSec) : 0;
    const nextEnd = edited ? Math.min(newDurationSec, edited.endSec) : 0;
    if (!edited || !mediaOverlayLastsLongEnough(nextStart, nextEnd)) {
      changed = true;
      continue;
    }
    // Overlay time the edit removed before the new start: the footage the old timeline played
    // between the old start and the footage now at the start.
    const removedHeadSec = roundMs(keptSourceSec(oldMap, sourceStartSec, editedToSource(newMap, nextStart)));
    const nextSourceStartSec = removedHeadSec > 0 ? roundMs(overlay.sourceStartSec + removedHeadSec) : overlay.sourceStartSec;
    // Media time past the schema ceiling cannot be represented; clamping it would change what plays.
    if (nextSourceStartSec > MEDIA_OVERLAY_LIMITS.maxSourceStartSec) {
      changed = true;
      continue;
    }
    const candidate = nextStart === overlay.startSec && nextEnd === overlay.endSec && nextSourceStartSec === overlay.sourceStartSec
      ? overlay
      : { ...overlay, startSec: nextStart, endSec: nextEnd, sourceStartSec: nextSourceStartSec };
    if (mostSimultaneousMediaOverlays([...rebased, candidate]) > MEDIA_OVERLAY_LIMITS.simultaneous) {
      changed = true;
      continue;
    }
    if (candidate !== overlay) changed = true;
    rebased.push(candidate);
  }
  return changed ? rebased : overlays;
}

/** Keeps scene layout edits and scene background looks (any record with a range in edited time) on the same
 * source footage when cuts or clip boundaries move the edited timeline. Records whose footage is fully removed
 * (or left shorter than `minDurationSec`, 0 for backgrounds, which are dropped only when empty) are dropped. */
function rebaseSceneRanges<T extends { startSec: number; endSec: number }>(
  selections: T[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
  minDurationSec: number,
): T[] {
  if (selections.length === 0) return selections;
  let changed = false;
  const rebased: T[] = [];
  for (const selection of selections) {
    // Half-open: the start maps forward onto the footage that plays at it,
    // the end back onto the last footage the edit covered, so an edit ending
    // at a cut never reaches across it when the cut is restored.
    const sourceStartSec = editedToSource(oldMap, selection.startSec);
    const sourceEndSec = editedEndToSource(oldMap, selection.endSec);
    const edited = sourceRangeToEdited(newMap, {
      startSec: Math.max(newMap.clipStartSec, sourceStartSec),
      endSec: Math.min(newMap.clipEndSec, sourceEndSec),
    });
    if (!edited || edited.endSec <= edited.startSec || edited.endSec - edited.startSec < minDurationSec) {
      changed = true;
      continue;
    }
    if (
      edited.startSec === selection.startSec &&
      edited.endSec === selection.endSec
    ) {
      rebased.push(selection);
    } else {
      changed = true;
      rebased.push({
        ...selection,
        startSec: edited.startSec,
        endSec: edited.endSec,
      });
    }
  }
  return changed ? rebased : selections;
}

/** Applies the timed-overlay rebases (text, SFX, Motion Graphics, Media Overlays, music, layouts, backgrounds) to `doc.studioEdits` and
 *  folds the result back into a (possibly-unchanged-reference)
 *  `studioEdits`, so callers can spread it into the next document without an
 *  extra branch. */
function rebaseStudioEdits(
  doc: EditorDocument,
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
): StudioEdits {
  const textLayers = rebaseTextLayers(doc.studioEdits.textLayers, oldMap, newMap);
  const sfx = rebaseSfxPlacements(doc.studioEdits.sfx, oldMap, newMap);
  const motionGraphics = rebaseMotionGraphics(doc.studioEdits.motionGraphics, oldMap, newMap);
  const musicBlocks = rebaseMusicBlocks(doc.studioEdits.music.blocks, oldMap, newMap);
  const layoutScenes = rebaseSceneRanges(doc.studioEdits.layout.scenes, oldMap, newMap, SCENE_LAYOUT_EDIT_MIN_DURATION_SEC);
  const backgroundScenes = rebaseSceneRanges(doc.studioEdits.background.scenes, oldMap, newMap, 0);
  const mediaOverlays = rebaseMediaOverlays(doc.studioEdits.mediaOverlays, oldMap, newMap);
  if (
    mediaOverlays === doc.studioEdits.mediaOverlays &&
    textLayers === doc.studioEdits.textLayers &&
    sfx === doc.studioEdits.sfx &&
    motionGraphics === doc.studioEdits.motionGraphics &&
    musicBlocks === doc.studioEdits.music.blocks &&
    layoutScenes === doc.studioEdits.layout.scenes &&
    backgroundScenes === doc.studioEdits.background.scenes
  ) {
    return doc.studioEdits;
  }
  return {
    ...doc.studioEdits,
    textLayers,
    sfx,
    motionGraphics,
    mediaOverlays,
    music:
      musicBlocks === doc.studioEdits.music.blocks
        ? doc.studioEdits.music
        : { ...doc.studioEdits.music, blocks: musicBlocks },
    layout:
      layoutScenes === doc.studioEdits.layout.scenes
        ? doc.studioEdits.layout
        : { ...doc.studioEdits.layout, scenes: layoutScenes },
    background:
      backgroundScenes === doc.studioEdits.background.scenes
        ? doc.studioEdits.background
        : { ...doc.studioEdits.background, scenes: backgroundScenes },
  };
}

const SCENE_EDGE_EPSILON_SEC = 0.0005;

/**
 * Keeps Scene Blocks attached to the footage they were inserted beside when
 * the edited source timeline changes under them (cuts, reverts, clip trims),
 * and closes the gaps left by Scenes that `keep` drops. A Scene's insertion
 * point is its anchor minus the Scenes before it; that point follows its
 * source instant onto the new timeline, except that a Scene at the start or
 * the end stays there. Order and durations never change, so anchors are
 * recomposed in order. Returns `blocks` itself when nothing moves.
 *
 * The plan gate (`assertEditorDocumentFeatureDelta`) uses this to tell these
 * shifts apart from a user moving a Scene.
 */
export function rebaseSceneBlocks(
  blocks: SceneBlock[],
  oldMap: EditedTimeMap,
  newMap: EditedTimeMap,
  keep: (block: SceneBlock) => boolean = () => true,
): SceneBlock[] {
  if (blocks.length === 0) return blocks;
  const insertionPoint = (baseSec: number) => {
    if (oldMap === newMap) return baseSec;
    if (baseSec <= SCENE_EDGE_EPSILON_SEC) return 0;
    if (baseSec >= oldMap.editedDurationSec - SCENE_EDGE_EPSILON_SEC) return newMap.editedDurationSec;
    return Math.min(newMap.editedDurationSec, sourceToEdited(newMap, editedToSource(oldMap, baseSec)));
  };
  let oldInsertedSec = 0;
  let newInsertedSec = 0;
  let changed = false;
  const rebased: SceneBlock[] = [];
  for (const block of sortSceneBlocks(blocks)) {
    const baseSec = block.anchorSec - oldInsertedSec;
    oldInsertedSec += block.durationSec;
    if (!keep(block)) {
      changed = true;
      continue;
    }
    const anchorSec = insertionPoint(baseSec) + newInsertedSec;
    newInsertedSec += block.durationSec;
    if (anchorSec === block.anchorSec) {
      rebased.push(block);
    } else {
      changed = true;
      rebased.push({ ...block, anchorSec });
    }
  }
  return changed ? rebased : blocks;
}

/** Shortens media motions to a timeline that shrank (cuts, removed or
 *  shortened Scenes) and drops those left with no window, so cleaning up
 *  never yields a document the save refuses. */
function fitMediaMotions(
  motions: MediaMotion[],
  sourceDurationSec: number,
  sceneBlocks: readonly SceneBlock[],
): MediaMotion[] {
  // Same total as the document schema's bound.
  const totalSec = sourceDurationSec + sceneBlocks.reduce((sum, scene) => sum + scene.durationSec, 0);
  if (motions.every((motion) => motion.endSec <= totalSec)) return motions;
  return motions.flatMap((motion) => {
    if (motion.endSec <= totalSec) return [motion];
    return motion.startSec < totalSec ? [{ ...motion, endSec: totalSec }] : [];
  });
}

function fitMediaMotionsToDocument(doc: EditorDocument): EditorDocument {
  const mediaMotions = fitMediaMotions(
    doc.mediaMotions,
    buildClipCutPlan(doc.deletedRanges, documentWindow(doc)).map.editedDurationSec,
    doc.sceneBlocks,
  );
  return mediaMotions === doc.mediaMotions ? doc : { ...doc, mediaMotions };
}

/** Everything timed on the edited timeline, moved with it when cuts or the
 *  clip window change. */
function rebaseTimeline(
  doc: EditorDocument,
  oldWindow: ClipWindow,
  oldDeletedRanges: SourceRange[],
  newWindow: ClipWindow,
  newDeletedRanges: SourceRange[],
) {
  const oldMap = buildClipCutPlan(oldDeletedRanges, oldWindow).map;
  const newMap = buildClipCutPlan(newDeletedRanges, newWindow).map;
  const sceneBlocks = rebaseSceneBlocks(doc.sceneBlocks, oldMap, newMap);
  return {
    studioEdits: rebaseStudioEdits(doc, oldMap, newMap),
    sceneBlocks,
    mediaMotions: fitMediaMotions(doc.mediaMotions, newMap.editedDurationSec, sceneBlocks),
  };
}

function clampCensorSegmentsToWindow(
  segments: readonly CensorSegment[],
  window: ClipWindow,
): CensorSegment[] {
  return segments.flatMap((segment) => {
    const sourceStartSec = Math.max(segment.sourceStartSec, window.startSec);
    const sourceEndSec = Math.min(segment.sourceEndSec, window.endSec);
    return sourceEndSec > sourceStartSec
      ? [{ ...segment, sourceStartSec, sourceEndSec }]
      : [];
  });
}

/** Pure reducer: every studio mutation flows through here. */
export function applyEditorAction(
  doc: EditorDocument,
  action: EditorAction,
): EditorDocument {
  switch (action.type) {
    case "setCaptionPreset":
      return captionPresetsEqual(action.captionPreset, doc.captionPreset)
        ? doc
        : { ...doc, captionPreset: action.captionPreset };
    case "setTranscriptSlice":
      return transcriptSlicesEqual(action.transcriptSlice, doc.transcriptSlice)
        ? doc
        : { ...doc, transcriptSlice: action.transcriptSlice };
    case "updateWordText": {
      const utterance = doc.transcriptSlice[action.utteranceIndex];
      const word = utterance?.words[action.wordIndex];
      if (!utterance || !word) return doc;
      // Phase B step 10: change ONLY this word's text and rebuild the
      // utterance text — never redistribute the other words' timings.
      const words = utterance.words.map((w, i) =>
        i === action.wordIndex ? { ...w, word: action.text } : w,
      );
      const updated = {
        ...utterance,
        words,
        text: joinTranscriptWords(words),
      };
      return {
        ...doc,
        transcriptSlice: doc.transcriptSlice.map((u, i) =>
          i === action.utteranceIndex ? updated : u,
        ),
      };
    }
    case "setStudioEdits":
      if (studioEditsEqual(action.studioEdits, doc.studioEdits)) return doc;
      // Refuse here what the save would refuse (the STUDIO_EDIT_LIMITS caps,
      // overlapping B-roll, empty text), so the editor never holds a
      // document autosave can't store.
      return studioEditsSchema.safeParse(action.studioEdits).success
        ? { ...doc, studioEdits: action.studioEdits }
        : doc;
    case "setCaptionEmphasis": {
      // Beyond the override cap the edit is refused, as the save would refuse it.
      const studioEdits = withCaptionEmphasis(doc.studioEdits, action.keys, action.value);
      return studioEdits === null || studioEditsEqual(studioEdits, doc.studioEdits)
        ? doc
        : { ...doc, studioEdits };
    }
    case "setCaptionEmojis":
    case "replaceCaptionEmojis": {
      // Beyond the emoji cap the edit is refused, as the save would refuse it.
      const studioEdits = action.type === "setCaptionEmojis"
        ? withCaptionEmojis(doc.studioEdits, action.entries)
        : replaceCaptionEmojis(doc.studioEdits, action.value);
      return studioEdits === null || studioEditsEqual(studioEdits, doc.studioEdits)
        ? doc
        : { ...doc, studioEdits };
    }
    case "setBrollUrl":
      return action.brollUrl === doc.brollUrl
        ? doc
        : { ...doc, brollUrl: action.brollUrl };
    case "deleteRange": {
      const window = documentWindow(doc);
      const deletedRanges = normalizeDeletedRanges(
        [...doc.deletedRanges, action.range],
        window,
      );
      if (deletedRangesEqual(deletedRanges, doc.deletedRanges, window)) return doc;
      // Fix 2: a delete can shift every kept frame after it — rebase text
      // layers, SFX, and Scenes so they keep pointing at the same underlying
      // footage (see rebaseTextLayers's and rebaseSceneBlocks's doc comments).
      return { ...doc, deletedRanges, ...rebaseTimeline(doc, window, doc.deletedRanges, window, deletedRanges) };
    }
    case "revertRange": {
      const window = documentWindow(doc);
      const deletedRanges = subtractDeletedRange(doc.deletedRanges, action.range, window);
      if (deletedRangesEqual(deletedRanges, doc.deletedRanges, window)) return doc;
      return { ...doc, deletedRanges, ...rebaseTimeline(doc, window, doc.deletedRanges, window, deletedRanges) };
    }
    case "setDeletedRanges": {
      const window = documentWindow(doc);
      const deletedRanges = normalizeDeletedRanges(action.ranges, window);
      if (deletedRangesEqual(deletedRanges, doc.deletedRanges, window)) return doc;
      return { ...doc, deletedRanges, ...rebaseTimeline(doc, window, doc.deletedRanges, window, deletedRanges) };
    }
    case "setClipBoundaries": {
      if (action.startSec === doc.clipStartSec && action.endSec === doc.clipEndSec) {
        return doc;
      }
      const oldWindow = documentWindow(doc);
      const newWindow = { startSec: action.startSec, endSec: action.endSec };
      // Rebase deletions into the new window so trim can never leave cuts
      // dangling outside the clip.
      const deletedRanges = normalizeDeletedRanges(doc.deletedRanges, newWindow);
      // Fix 2: the window itself moving (not just deletedRanges) can shift
      // every text layer's rebased edited position too — same rebase used
      // by the delete/revert branches, just against the new window as well
      // as any deletedRanges renormalization it forced.
      const timeline = rebaseTimeline(
        doc,
        oldWindow,
        doc.deletedRanges,
        newWindow,
        deletedRanges,
      );
      return {
        ...doc,
        clipStartSec: action.startSec,
        clipEndSec: action.endSec,
        deletedRanges,
        ...timeline,
        censorSegments: clampCensorSegmentsToWindow(doc.censorSegments, newWindow),
      };
    }
    case "trimClip": {
      // Vizard-parity Phase B step 13 (in-studio trim): the composite action
      // a boundary-changing trim commit dispatches — ONE history frame for
      // what is really two related mutations (the window AND the
      // transcriptSlice that has to describe it), so undo restores both
      // together instead of leaving a half-trimmed document reachable
      // mid-stack. Internally this is exactly `setClipBoundaries` plus
      // `setTranscriptSlice`'s own logic (deletedRanges renormalized into
      // the new window, text layers rebased through it) — no new rebase
      // rules, just applied atomically.
      const boundariesChanged =
        action.startSec !== doc.clipStartSec || action.endSec !== doc.clipEndSec;
      const transcriptChanged = !transcriptSlicesEqual(
        action.transcriptSlice,
        doc.transcriptSlice,
      );
      if (!boundariesChanged && !transcriptChanged) return doc;

      const oldWindow = documentWindow(doc);
      const newWindow = { startSec: action.startSec, endSec: action.endSec };
      const deletedRanges = normalizeDeletedRanges(doc.deletedRanges, newWindow);
      const timeline = rebaseTimeline(
        doc,
        oldWindow,
        doc.deletedRanges,
        newWindow,
        deletedRanges,
      );
      return {
        ...doc,
        clipStartSec: action.startSec,
        clipEndSec: action.endSec,
        transcriptSlice: action.transcriptSlice,
        deletedRanges,
        ...timeline,
        censorSegments: clampCensorSegmentsToWindow(doc.censorSegments, newWindow),
      };
    }
    case "insertSceneBlock": {
      if (!sceneBlockSchema.safeParse(action.scene).success) return doc;
      if (action.scene.templateSnapshot && doc.sceneBlocks.some((scene) =>
        scene.anchorSec === action.scene.anchorSec &&
        scene.templateSnapshot?.fingerprint === action.scene.templateSnapshot?.fingerprint)) {
        return doc;
      }
      const sceneBlocks = insertSceneBlock(doc.sceneBlocks, action.scene);
      return sceneBlocks ? validatedTimedMutation(doc, { ...doc, sceneBlocks }) : doc;
    }
    case "moveSceneBlock": {
      const removed = removeSceneBlock(doc.sceneBlocks, action.id);
      if (!removed) return doc;
      const moved = { ...removed.removed, anchorSec: action.anchorSec };
      if (!sceneBlockSchema.safeParse(moved).success) return doc;
      const sceneBlocks = insertSceneBlock(removed.blocks, moved);
      return sceneBlocks ? validatedTimedMutation(doc, { ...doc, sceneBlocks }) : doc;
    }
    case "trimSceneBlock": {
      const scene = doc.sceneBlocks.find((block) => block.id === action.id);
      if (!scene || scene.durationSec === action.durationSec || sceneDurationIssue(scene.content, action.durationSec)) return doc;
      const delta = action.durationSec - scene.durationSec;
      return validatedTimedMutation(doc, fitMediaMotionsToDocument({
        ...doc,
        sceneBlocks: sortSceneBlocks(doc.sceneBlocks.map((block) => {
          if (block.id === action.id) return { ...block, durationSec: action.durationSec };
          return block.anchorSec > scene.anchorSec
            ? { ...block, anchorSec: block.anchorSec + delta }
            : block;
        })),
      }));
    }
    case "duplicateSceneBlock": {
      const scene = doc.sceneBlocks.find((block) => block.id === action.id);
      if (!scene) return doc;
      const copy = { ...structuredClone(scene), id: action.duplicateId, anchorSec: scene.anchorSec + scene.durationSec };
      const sceneBlocks = insertSceneBlock(doc.sceneBlocks, copy);
      return sceneBlocks ? validatedTimedMutation(doc, { ...doc, sceneBlocks }) : doc;
    }
    case "replaceSceneBlock": {
      const scene = doc.sceneBlocks.find((block) => block.id === action.id);
			if (!scene) return doc;
			const maximumDuration = action.content.kind === "video"
				? action.content.sourceEndSec - action.content.sourceStartSec
				: 30;
			const minimumDuration = action.content.kind === "video" ? 0.1 : 1;
			const durationSec = Math.min(maximumDuration, Math.max(minimumDuration, action.durationSec ?? scene.durationSec));
			if (JSON.stringify(scene.content) === JSON.stringify(action.content) && scene.durationSec === durationSec) return doc;
			const delta = durationSec - scene.durationSec;
			return validatedTimedMutation(doc, fitMediaMotionsToDocument({
				...doc,
				sceneBlocks: sortSceneBlocks(doc.sceneBlocks.map((block) => {
					if (block.id === action.id) return { ...block, content: action.content, durationSec, templateSnapshot: null };
					return block.anchorSec > scene.anchorSec ? { ...block, anchorSec: block.anchorSec + delta } : block;
				})),
			}));
		}
		case "updateSceneMotion": {
			const scene = doc.sceneBlocks.find((block) => block.id === action.id);
			if (!scene || JSON.stringify(scene.motion) === JSON.stringify(action.motion)) return doc;
			return validatedTimedMutation(doc, {
				...doc,
				sceneBlocks: doc.sceneBlocks.map((block) => block.id === action.id
					? { ...block, motion: action.motion, templateSnapshot: null }
					: block),
			});
    }
    case "deleteSceneBlock": {
      const removed = removeSceneBlock(doc.sceneBlocks, action.id);
      if (!removed) return doc;
      const mediaMotions = doc.mediaMotions.filter((motion) =>
        motion.target.kind !== "scene_block" || motion.target.sceneBlockId !== action.id);
      return validatedTimedMutation(doc, fitMediaMotionsToDocument({ ...doc, sceneBlocks: removed.blocks, mediaMotions }));
    }
    case "insertCensorSegment":
      return doc.censorSegments.some((segment) => segment.id === action.segment.id)
        ? doc
        : validatedTimedMutation(doc, { ...doc, censorSegments: [...doc.censorSegments, action.segment] });
    case "setCensorSegments":
      return timedEditsEqual(doc.censorSegments, action.segments)
        ? doc
        : validatedTimedMutation(doc, { ...doc, censorSegments: action.segments });
    case "updateCensorSegment": {
      const current = doc.censorSegments.find((segment) => segment.id === action.id);
      if (!current) return doc;
      const next: CensorSegment = { ...action.segment, id: action.id };
      return JSON.stringify(current) === JSON.stringify(next)
        ? doc
        : validatedTimedMutation(doc, { ...doc, censorSegments: doc.censorSegments.map((segment) => segment.id === action.id ? next : segment) });
    }
    case "removeCensorSegment":
      return doc.censorSegments.some((segment) => segment.id === action.id)
        ? validatedTimedMutation(doc, { ...doc, censorSegments: doc.censorSegments.filter((segment) => segment.id !== action.id) })
        : doc;
    case "setCensorSegmentEnabled":
      return doc.censorSegments.some((segment) => segment.id === action.id && segment.enabled !== action.enabled)
        ? validatedTimedMutation(doc, { ...doc, censorSegments: doc.censorSegments.map((segment) => segment.id === action.id ? { ...segment, enabled: action.enabled } : segment) })
        : doc;
    case "insertMediaMotion": {
      const targetSceneId = action.motion.target.kind === "scene_block"
        ? action.motion.target.sceneBlockId
        : null;
      return doc.mediaMotions.some((motion) => motion.id === action.motion.id) ||
        (targetSceneId !== null && !doc.sceneBlocks.some((scene) => scene.id === targetSceneId))
        ? doc
        : validatedTimedMutation(doc, { ...doc, mediaMotions: [...doc.mediaMotions, action.motion] });
    }
    case "updateMediaMotion": {
      const current = doc.mediaMotions.find((motion) => motion.id === action.id);
      const targetSceneId = action.motion.target.kind === "scene_block"
        ? action.motion.target.sceneBlockId
        : null;
      if (!current || (targetSceneId !== null && !doc.sceneBlocks.some((scene) => scene.id === targetSceneId))) return doc;
      const next: MediaMotion = { ...action.motion, id: action.id };
      return JSON.stringify(current) === JSON.stringify(next)
        ? doc
        : validatedTimedMutation(doc, { ...doc, mediaMotions: doc.mediaMotions.map((motion) => motion.id === action.id ? next : motion) });
    }
    case "removeMediaMotion":
      return doc.mediaMotions.some((motion) => motion.id === action.id)
        ? validatedTimedMutation(doc, { ...doc, mediaMotions: doc.mediaMotions.filter((motion) => motion.id !== action.id) })
        : doc;
    case "setMediaMotionEnabled":
      return doc.mediaMotions.some((motion) => motion.id === action.id && motion.enabled !== action.enabled)
        ? validatedTimedMutation(doc, { ...doc, mediaMotions: doc.mediaMotions.map((motion) => motion.id === action.id ? { ...motion, enabled: action.enabled } : motion) })
        : doc;
    case "reset":
      return action.original;
  }
}

export interface EditorHistory {
  past: EditorDocument[];
  present: EditorDocument;
  future: EditorDocument[];
  /** Coalescing key of the entry on top of `past` (slider drags, canvas drags). */
  lastCoalesceKey: string | null;
}

export const EDITOR_HISTORY_LIMIT = 100;

export function createEditorHistory(doc: EditorDocument): EditorHistory {
  return { past: [], present: doc, future: [], lastCoalesceKey: null };
}

/**
 * Apply an action, recording history. Passing the same `coalesceKey` as the
 * previous apply collapses the two into one undo step (continuous gestures);
 * any other key — or none — starts a new step.
 */
export function applyWithHistory(
  history: EditorHistory,
  action: EditorAction,
  options?: { coalesceKey?: string },
): EditorHistory {
  const next = applyEditorAction(history.present, action);
  if (next === history.present) return history;

  const coalesceKey = options?.coalesceKey ?? null;
  const coalesce =
    coalesceKey !== null && coalesceKey === history.lastCoalesceKey;

  const past = coalesce
    ? history.past
    : [...history.past, history.present].slice(-EDITOR_HISTORY_LIMIT);

  return { past, present: next, future: [], lastCoalesceKey: coalesceKey };
}

export function canUndo(history: EditorHistory): boolean {
  return history.past.length > 0;
}

export function canRedo(history: EditorHistory): boolean {
  return history.future.length > 0;
}

export function undoEditor(history: EditorHistory): EditorHistory {
  const previous = history.past[history.past.length - 1];
  if (!previous) return history;
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
    lastCoalesceKey: null,
  };
}

export function redoEditor(history: EditorHistory): EditorHistory {
  const next = history.future[0];
  if (!next) return history;
  return {
    past: [...history.past, history.present].slice(-EDITOR_HISTORY_LIMIT),
    present: next,
    future: history.future.slice(1),
    lastCoalesceKey: null,
  };
}

/**
 * A clip's length as it is exported: its source window minus the ranges cut
 * from it, plus its scene blocks. This is what the export snapshot records as
 * `durationSec`, so anything that needs a clip's length before it is exported
 * (Finishing ranking) uses this to agree with the length measured afterwards.
 * Stored JSON that no longer parses counts as no cuts and no scenes.
 */
export function clipExportDurationSec(clip: {
  startSec: number;
  endSec: number;
  deletedRanges: unknown;
  sceneBlocks: unknown;
}): number {
  const ranges = deletedRangesSchema.safeParse(clip.deletedRanges ?? []);
  const scenes = z.array(sceneBlockSchema).safeParse(clip.sceneBlocks ?? []);
  const sourceDurationSec = buildClipCutPlan(ranges.success ? ranges.data : [], {
    startSec: clip.startSec,
    endSec: clip.endSec,
  }).editedDurationSec;
  return sourceDurationSec + (scenes.success ? scenes.data.reduce((sum, scene) => sum + scene.durationSec, 0) : 0);
}

/**
 * Where a Scene Block placed at a clip's start or end anchors: zero, or the
 * retained source duration from the canonical cut plan plus every Scene Block
 * already inserted. The raw edit map can keep sub-100 ms fragments the cut plan
 * discards, so an end anchor from it can lie past the timeline (ADR 0004).
 */
export function sceneBoundaryAnchorSec(
  document: Pick<EditorDocument, "clipStartSec" | "clipEndSec" | "deletedRanges" | "sceneBlocks">,
  placement: "start" | "end",
): number {
  if (placement === "start") return 0;
  return buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec }).editedDurationSec
    + document.sceneBlocks.reduce((sum, scene) => sum + scene.durationSec, 0);
}

/** A clip's default intro and outro, frozen once per generation; null when there is none. */
export interface DefaultSceneBlocks { intro: SceneBlock | null; outro: SceneBlock | null }

export const NO_DEFAULT_SCENE_BLOCKS: DefaultSceneBlocks = Object.freeze({ intro: null, outro: null });

/**
 * Inserts the frozen defaults through the Editor Document action: the intro at
 * zero, then the outro at the end including the intro. A block the action
 * refuses (it does not fit the document's duration cap) is skipped; the rest of
 * the document is unchanged.
 */
export function insertDefaultSceneBlocks(document: EditorDocument, scenes: DefaultSceneBlocks): EditorDocument {
  let next = document;
  for (const [scene, placement] of [[scenes.intro, "start"], [scenes.outro, "end"]] as const) {
    if (scene) next = applyEditorAction(next, { type: "insertSceneBlock", scene: { ...scene, anchorSec: sceneBoundaryAnchorSec(next, placement) } });
  }
  return next;
}
