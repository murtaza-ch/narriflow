import { z } from "zod";
import { deletedRangesSchema } from "./edit-ranges";
import { normalizedRectSchema } from "./scene-layout";

/**
 * Layout evidence stored on `Clip.layoutEvidence`: facts about the footage
 * produced once by `prepare_clip` (fable-advice.md §2.1). It depends on the
 * source window and cuts only, never on layout preferences or scene edits,
 * so changing a layout never reprocesses anything. The composition plan
 * chooses and frames every tile from it.
 *
 * Coordinates are source-normalized (0..1); times are edited (post-cut)
 * seconds from the clip start.
 */

export const LAYOUT_EVIDENCE_VERSION = 1 as const;
export const LAYOUT_EVIDENCE_ENGINE = "scene-evidence-v1" as const;

export const LAYOUT_EVIDENCE_MAX_SCENES = 128;
export const LAYOUT_EVIDENCE_MAX_SUBJECTS = 4;
export const LAYOUT_EVIDENCE_MAX_TRACK_KEYS = 24;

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
  /** Smoothed face centre over edited time, strictly increasing. */
  track: z.array(layoutEvidenceTrackKeySchema).max(LAYOUT_EVIDENCE_MAX_TRACK_KEYS),
});

export const layoutEvidenceSceneSchema = z.strictObject({
  startSec: z.number().finite().min(0),
  endSec: z.number().finite(),
  /** Majority of the scene's samples show camera footage or graphics. */
  content: z.enum(["camera", "graphics"]),
  /** More than four faces seen, or seats not co-observed. */
  group: z.boolean(),
  /** The clip's facecam face is on screen in this scene. */
  facecam: z.boolean(),
  /** Co-observed subjects only, left to right. */
  subjects: z.array(layoutEvidenceSubjectSchema).max(LAYOUT_EVIDENCE_MAX_SUBJECTS),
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
    clipStartSec: z.number().finite().min(0),
    clipEndSec: z.number().finite(),
    deletedRanges: deletedRangesSchema,
    editedDurationSec: z.number().finite().gt(0),
    sourceWidth: z.number().int().positive(),
    sourceHeight: z.number().int().positive(),
    /** A camera inset pinned to one frame position for the clip, or null. */
    facecam: normalizedRectSchema.nullable(),
    /** "static" = screen recording, "moving" = gameplay or camera footage, null = too few samples. */
    contentMotion: z.enum(["static", "moving"]).nullable(),
    /** Contiguous, covering [0, editedDurationSec]. */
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
export type LayoutEvidenceScene = z.infer<typeof layoutEvidenceSceneSchema>;
export type ClipLayoutEvidence = z.infer<typeof clipLayoutEvidenceSchema>;
export type ClipLayoutEvidenceFailure = z.infer<typeof clipLayoutEvidenceFailureSchema>;
export type ClipLayoutEvidenceOutcome = ClipLayoutEvidence | ClipLayoutEvidenceFailure;

type EvidenceIssue = { message: string; path: (string | number)[] };

/**
 * The cross-field rules zod fields cannot state: the clip window holds the
 * edited duration, scenes are contiguous over [0, editedDurationSec], and
 * each scene's subjects are unique, left to right, with tracks inside the
 * scene in increasing time.
 */
function layoutEvidenceIssue(
  evidence: Pick<
    ClipLayoutEvidence,
    "clipStartSec" | "clipEndSec" | "editedDurationSec" | "scenes"
  >,
): EvidenceIssue | null {
  const windowSec = evidence.clipEndSec - evidence.clipStartSec;
  if (evidence.editedDurationSec > windowSec + TIME_EPSILON_SEC) {
    return {
      message: "editedDurationSec exceeds the clip window",
      path: ["editedDurationSec"],
    };
  }
  let expectedStart = 0;
  for (const [index, scene] of evidence.scenes.entries()) {
    const path = ["scenes", index];
    if (Math.abs(scene.startSec - expectedStart) > TIME_EPSILON_SEC) {
      return { message: "scenes must be contiguous from 0", path: [...path, "startSec"] };
    }
    if (scene.endSec <= scene.startSec) {
      return { message: "a scene must end after it starts", path: [...path, "endSec"] };
    }
    const subjectIssue = sceneSubjectsIssue(scene);
    if (subjectIssue) {
      return { message: subjectIssue.message, path: [...path, "subjects", ...subjectIssue.path] };
    }
    expectedStart = scene.endSec;
  }
  if (Math.abs(expectedStart - evidence.editedDurationSec) > TIME_EPSILON_SEC) {
    return { message: "scenes must end at editedDurationSec", path: ["scenes"] };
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

/** Window bounds agree within this; evidence is measured on the same cut plan. */
export const LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC = 0.05;

/**
 * Whether evidence was measured for this clip window and cut list. Evidence
 * for another window reads as not analysed: Clip Preparation measures it again.
 */
export function layoutEvidenceMatchesClipWindow(
  evidence: Pick<ClipLayoutEvidence, "clipStartSec" | "clipEndSec" | "deletedRanges">,
  window: { clipStartSec: number; clipEndSec: number; deletedRanges: readonly { startSec: number; endSec: number }[] },
): boolean {
  const close = (left: number, right: number) => Math.abs(left - right) <= LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC;
  return (
    close(evidence.clipStartSec, window.clipStartSec) &&
    close(evidence.clipEndSec, window.clipEndSec) &&
    evidence.deletedRanges.length === window.deletedRanges.length &&
    evidence.deletedRanges.every(
      (range, index) =>
        close(range.startSec, window.deletedRanges[index]!.startSec) &&
        close(range.endSec, window.deletedRanges[index]!.endSec),
    )
  );
}
