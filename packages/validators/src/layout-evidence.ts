import { z } from "zod";
import { normalizedRectSchema } from "./scene-layout";

/**
 * Layout evidence stored on `Clip.layoutEvidence`: facts about the footage
 * produced once by `prepare_clip` (fable-advice.md §2.1). It depends on the
 * source window and cuts only, never on layout preferences or scene edits,
 * so changing a layout never reprocesses anything. The composition plan
 * chooses and frames every tile from it.
 *
 * Coordinates are source-normalized (0..1); times are absolute source
 * seconds. Evidence is a function of the source, the analysed range and the
 * engine only, never of the clip's trim or cuts: the composition plan
 * projects it through the clip's cut plan (`projectLayoutEvidence`), so an
 * edit never retires it.
 */

export const LAYOUT_EVIDENCE_VERSION = 2 as const;
export const LAYOUT_EVIDENCE_ENGINE = "scene-evidence-v3" as const;

export const LAYOUT_EVIDENCE_MAX_SCENES = 128;
export const LAYOUT_EVIDENCE_MAX_SUBJECTS = 4;
export const LAYOUT_EVIDENCE_MAX_TRACK_KEYS = 24;
/** Three bars split a frame into four panels, one per subject. */
export const LAYOUT_EVIDENCE_MAX_DIVIDERS = LAYOUT_EVIDENCE_MAX_SUBJECTS - 1;

/** Float slack for scene boundaries written by the media worker. */
const TIME_EPSILON_SEC = 1e-3;

const unitSchema = z.number().finite().min(0).max(1);

export const layoutEvidenceTrackKeySchema = z.strictObject({
  timeSec: z.number().finite().min(0),
  cx: unitSchema,
  cy: unitSchema,
});

export const layoutEvidenceSubjectSchema = z.strictObject({
  id: z.string().min(1).max(100),
  /** Median face centre and height. */
  cx: unitSchema,
  cy: unitSchema,
  h: z.number().finite().gt(0).max(1),
  /** Share of the scene's samples that saw this face. */
  presence: unitSchema,
  /** Share of the scene's speech mapped to this face; null without speaker data. */
  speechShare: unitSchema.nullable(),
  /** Smoothed face centre over source time, strictly increasing. */
  track: z.array(layoutEvidenceTrackKeySchema).max(LAYOUT_EVIDENCE_MAX_TRACK_KEYS),
});

/**
 * A Divider: the vertical bar or gap that splits a composite source into
 * side-by-side camera panels. `x` is its centre and `w` its width, both as
 * fractions of the source width.
 */
export const layoutEvidenceDividerSchema = z.strictObject({
  x: unitSchema,
  w: unitSchema,
});

export const layoutEvidenceSceneSchema = z.strictObject({
  startSec: z.number().finite().min(0),
  endSec: z.number().finite(),
  /** More than four faces seen, seats not co-observed, or a face the subject's track never reaches. */
  group: z.boolean(),
  /** The clip's facecam face is on screen in this scene. */
  facecam: z.boolean(),
  /** Co-observed subjects only, left to right. */
  subjects: z.array(layoutEvidenceSubjectSchema).max(LAYOUT_EVIDENCE_MAX_SUBJECTS),
  /** The scene's Dividers, left to right, each between two subjects; [] when the source is not a composite. */
  dividers: z.array(layoutEvidenceDividerSchema).max(LAYOUT_EVIDENCE_MAX_DIVIDERS),
});

const envelopeIdentity = {
  version: z.literal(LAYOUT_EVIDENCE_VERSION),
  engine: z.literal(LAYOUT_EVIDENCE_ENGINE),
  sourceIdentity: z.string().min(1),
  analyzedAtISO: z.iso.datetime(),
};

export const clipLayoutEvidenceSchema = z
  .strictObject({
    ...envelopeIdentity,
    /** The analysed source range: the preview proxy's padded window. */
    rangeStartSec: z.number().finite().min(0),
    rangeEndSec: z.number().finite(),
    sourceWidth: z.number().int().positive(),
    sourceHeight: z.number().int().positive(),
    /** A camera inset pinned to one frame position for the clip, or null. */
    facecam: normalizedRectSchema.nullable(),
    /** "static" = screen recording, "moving" = gameplay or camera footage, null = too few samples. */
    contentMotion: z.enum(["static", "moving"]).nullable(),
    /** Contiguous, covering [rangeStartSec, rangeEndSec]. */
    scenes: z.array(layoutEvidenceSceneSchema).min(1).max(LAYOUT_EVIDENCE_MAX_SCENES),
  })
  .superRefine((evidence, ctx) => {
    const issue = layoutEvidenceIssue(evidence);
    if (issue) ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  });

export const clipLayoutEvidenceFailureSchema = z.strictObject({
  ...envelopeIdentity,
  state: z.literal("failed"),
  reason: z.enum(["analysis_unavailable", "detection_unavailable"]),
});

export type LayoutEvidenceTrackKey = z.infer<typeof layoutEvidenceTrackKeySchema>;
export type LayoutEvidenceSubject = z.infer<typeof layoutEvidenceSubjectSchema>;
export type LayoutEvidenceDivider = z.infer<typeof layoutEvidenceDividerSchema>;
export type LayoutEvidenceScene = z.infer<typeof layoutEvidenceSceneSchema>;
export type ClipLayoutEvidence = z.infer<typeof clipLayoutEvidenceSchema>;
export type ClipLayoutEvidenceFailure = z.infer<typeof clipLayoutEvidenceFailureSchema>;
export type ClipLayoutEvidenceOutcome = ClipLayoutEvidence | ClipLayoutEvidenceFailure;

type EvidenceIssue = { message: string; path: (string | number)[] };

/**
 * The cross-field rules zod fields cannot state: scenes are contiguous over
 * the analysed range, each scene's subjects are unique, left to right,
 * with tracks inside the scene in increasing time, and its dividers run left
 * to right.
 */
function layoutEvidenceIssue(
  evidence: Pick<ClipLayoutEvidence, "rangeStartSec" | "rangeEndSec" | "scenes">,
): EvidenceIssue | null {
  if (evidence.rangeEndSec <= evidence.rangeStartSec) {
    return { message: "the range must end after it starts", path: ["rangeEndSec"] };
  }
  let expectedStart = evidence.rangeStartSec;
  for (const [index, scene] of evidence.scenes.entries()) {
    const path = ["scenes", index];
    if (Math.abs(scene.startSec - expectedStart) > TIME_EPSILON_SEC) {
      return { message: "scenes must be contiguous from the range start", path: [...path, "startSec"] };
    }
    if (scene.endSec <= scene.startSec) {
      return { message: "a scene must end after it starts", path: [...path, "endSec"] };
    }
    const subjectIssue = sceneSubjectsIssue(scene);
    if (subjectIssue) {
      return { message: subjectIssue.message, path: [...path, "subjects", ...subjectIssue.path] };
    }
    const unordered = scene.dividers.findIndex((divider, i) => i > 0 && divider.x <= scene.dividers[i - 1]!.x);
    if (unordered >= 0) {
      return { message: "dividers must be ordered left to right", path: [...path, "dividers", unordered, "x"] };
    }
    expectedStart = scene.endSec;
  }
  if (Math.abs(expectedStart - evidence.rangeEndSec) > TIME_EPSILON_SEC) {
    return { message: "scenes must end at the range end", path: ["scenes"] };
  }
  return null;
}

function sceneSubjectsIssue(scene: LayoutEvidenceScene): EvidenceIssue | null {
  const ids = new Set(scene.subjects.map((subject) => subject.id));
  if (ids.size !== scene.subjects.length) {
    return { message: "subject ids must be unique in a scene", path: [] };
  }
  for (const [index, subject] of scene.subjects.entries()) {
    const previous = scene.subjects[index - 1];
    if (previous && subject.cx < previous.cx) {
      return { message: "subjects must be ordered left to right", path: [index, "cx"] };
    }
    let lastTime = Number.NEGATIVE_INFINITY;
    for (const [keyIndex, key] of subject.track.entries()) {
      if (
        key.timeSec <= lastTime ||
        key.timeSec < scene.startSec - TIME_EPSILON_SEC ||
        key.timeSec > scene.endSec + TIME_EPSILON_SEC
      ) {
        return {
          message: "track keys must increase in time inside the scene",
          path: [index, "track", keyIndex, "timeSec"],
        };
      }
      lastTime = key.timeSec;
    }
  }
  return null;
}

const clipLayoutEvidenceOutcomeSchema = z.union([
  clipLayoutEvidenceSchema,
  clipLayoutEvidenceFailureSchema,
]);

/**
 * Reads a stored `Clip.layoutEvidence` value. Null, absent, malformed or
 * another version all read as null: not analysed, so `prepare_clip`
 * produces it again.
 */
export function parseClipLayoutEvidence(value: unknown): ClipLayoutEvidenceOutcome | null {
  if (value === null || value === undefined) return null;
  const result = clipLayoutEvidenceOutcomeSchema.safeParse(value);
  return result.success ? result.data : null;
}

export function isClipLayoutEvidenceFailure(
  outcome: ClipLayoutEvidenceOutcome,
): outcome is ClipLayoutEvidenceFailure {
  return "state" in outcome;
}

/** A window edge within this of the range edge still counts as covered. */
export const LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC = 0.05;

export type LayoutEvidenceCoverage = "full" | "partial" | "none";

/**
 * How much of a clip's source window the evidence's analysed range covers:
 * `full` when both window edges are inside it, `none` when the window and the
 * range share nothing, else `partial` (the clip was extended past the padded
 * preview window). Trims and cuts inside the window never change it.
 */
export function layoutEvidenceCoverage(
  evidence: Pick<ClipLayoutEvidence, "rangeStartSec" | "rangeEndSec">,
  window: { startSec: number; endSec: number },
): LayoutEvidenceCoverage {
  const epsilon = LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC;
  if (evidence.rangeEndSec <= window.startSec + epsilon || evidence.rangeStartSec >= window.endSec - epsilon) {
    return "none";
  }
  return evidence.rangeStartSec <= window.startSec + epsilon && evidence.rangeEndSec >= window.endSec - epsilon
    ? "full"
    : "partial";
}
