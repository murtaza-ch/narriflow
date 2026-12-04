/**
 * Scene layout evidence (fable-advice.md §2.1, §3): facts about the footage
 * that the composition plan chooses and frames every layout from. Pure: no
 * FFmpeg, no detectors, no storage. The caller runs the multi-face, PiP and
 * scene-cut detectors, remaps their times onto the edited timeline, and
 * wraps this result in the `Clip.layoutEvidence` envelope.
 *
 * The evidence depends on the source window and cuts only, never on layout
 * preferences or scene edits. It reuses the old engine's shot, admission,
 * seat, speaker and track helpers, so a scene sees exactly what the old
 * engine saw; only the decision moved to `chooseSceneLayout`.
 */
import {
  type ClipLayoutEvidence,
  LAYOUT_EVIDENCE_MAX_SCENES,
  LAYOUT_EVIDENCE_MAX_SUBJECTS,
  LAYOUT_EVIDENCE_MAX_TRACK_KEYS,
  type LayoutEvidenceScene,
  type LayoutEvidenceSubject,
  type LayoutEvidenceTrackKey,
  type NormalizedRect,
} from "@narriflow/validators";
import {
  analyzeShot,
  assignSeatsToSpeakers,
  buildSpeakerTurns,
  cropTrackForSeat,
  deriveFaceDiscontinuityCuts,
  EDGE_SLIVER_SEC,
  filterAutomaticFaceSamples,
  type Shot,
  type ShotSeat,
  type SpeakerTurn,
  type SpeechWord,
  segmentShots,
  shotShowsGraphics,
  speechShareInWindow,
} from "./layout-engine";
import {
  classifyScreencast,
  confirmsFaceInRect,
  type PipCandidate,
  type PipRect,
  selectPipRect,
} from "./screen-layout";
import type { DetectedFace, MultiFaceSample } from "./two-up";

/** `pip_detect.py`'s result for the clip. */
export interface ScenePipDetection {
  movingPxFrac: number | null;
  insufficientSamples: boolean;
  candidates: PipCandidate[];
}

export interface BuildSceneEvidenceParams {
  /** Multi-face detector samples on the edited timeline. */
  samples: MultiFaceSample[];
  /** Source scene cuts on the edited timeline. */
  sceneCuts: number[];
  /** Diarized words on the edited timeline (`speechWordsFromUtterances`). */
  words: SpeechWord[];
  /** Edited clip duration. */
  durationSec: number;
  /** PiP detection, or null when it did not run. */
  pip: ScenePipDetection | null;
  /** `RenderConfig.pipMotionThreshold`; the calibrated default otherwise. */
  pipMotionThreshold?: number;
}

export type SceneEvidence = Pick<ClipLayoutEvidence, "facecam" | "contentMotion" | "scenes">;

/**
 * The clip's facecam. `pinned` marks one found by `gameplayFacecam`: a
 * broadcast overlay that stays for the whole clip, so every scene shows it
 * even where the detector loses the face (a streamer looking down).
 */
type ClipFacecam = Pick<SceneEvidence, "facecam" | "contentMotion"> & { readonly pinned: boolean };

/** Detection that stopped this long before the clip's end cannot speak for the tail. */
export const SCENE_EVIDENCE_MAX_TAIL_GAP_SEC = 3;
/** A source shot that shows more faces than this in a quarter of its samples is a group. */
export const SCENE_EVIDENCE_MAX_SUBJECT_FACES = 4;
/** One duplicate detection in a four-person shot must not make it a crowd. */
export const SCENE_EVIDENCE_CROWD_MIN_SHARE = 0.25;
/** A person who gets a tile was seen in at least this share of the scene... */
export const SCENE_SUBJECT_MIN_PRESENCE = 0.55;
/**
 * ...with a face at least this tall. Seated people in a wide four-person
 * shot measure 0.08–0.11 of the frame height; photos, audiences and B-roll
 * faces are smaller.
 */
export const SCENE_SUBJECT_MIN_FACE_HEIGHT = 0.07;
/** Scenes shorter than this carry no tracks (keeps the envelope small). */
export const SCENE_TRACK_MIN_SEC = 1;
/** A scene shows the facecam when this share of its samples has a face inside it. */
export const SCENE_FACECAM_MIN_SHARE = 0.5;
/**
 * A face opens a track at this score or better; weaker faces only continue a
 * recent track (the old engine's 0.85 rejected real people in wide group
 * shots, whose faces score 0.7–0.8).
 */
export const SCENE_FACE_MIN_START_SCORE = 0.7;
/** Face discontinuity cuts this close to a source cut duplicate it. */
const FACE_CUT_MERGE_SEC = 0.6;

/**
 * Builds the evidence's scenes plus the clip's facecam and content motion.
 * Returns null when detection cannot speak for the clip (no samples, or the
 * samples stop more than 3 s before the end); the caller records
 * `detection_unavailable`.
 *
 * Scenes are the clip's shots: source cuts plus the detector's own face
 * discontinuities, with sub-0.25 s slivers at either clip edge merged into
 * their neighbour. Each scene carries up to four co-observed subjects, left
 * to right. A scene is a `group` when its source shot shows more than four
 * faces in a quarter of its samples, a further face position was not co-observed with the subjects, or
 * a subject is too brief or too small to earn its own tile.
 */
export function buildSceneEvidence(params: BuildSceneEvidenceParams): SceneEvidence | null {
  const lastSample = params.samples.at(-1);
  if (params.durationSec <= 0 || !lastSample) return null;
  if (params.durationSec - lastSample.t > SCENE_EVIDENCE_MAX_TAIL_GAP_SEC) return null;

  const samples = filterAutomaticFaceSamples(params.samples, {
    minStartScore: SCENE_FACE_MIN_START_SCORE,
    resetAtSecs: params.sceneCuts,
  });
  const faceCuts = deriveFaceDiscontinuityCuts(samples).filter(
    (faceCut) =>
      !params.sceneCuts.some((sceneCut) => Math.abs(sceneCut - faceCut) < FACE_CUT_MERGE_SEC),
  );
  const shots = capShotCount(
    absorbEdgeShots(segmentShots([...params.sceneCuts, ...faceCuts], params.durationSec)),
    LAYOUT_EVIDENCE_MAX_SCENES,
  );
  // Crowds are judged per source shot, so an auxiliary face cut cannot hide
  // a crowd from the part of the camera shot that saw only a few faces.
  const crowdedSourceShots = segmentShots(params.sceneCuts, params.durationSec).filter((shot) => {
    const inShot = samplesIn(shot, samples);
    const crowded = inShot.filter(
      (sample) => sample.faces.length > SCENE_EVIDENCE_MAX_SUBJECT_FACES,
    ).length;
    return crowded > 0 && crowded >= SCENE_EVIDENCE_CROWD_MIN_SHARE * inShot.length;
  });
  const turns = buildSpeakerTurns(params.words);
  const clip = clipFacecam(params.pip, samples, params.pipMotionThreshold);

  const scenes = shots.map((shot, sceneIndex): LayoutEvidenceScene => {
    const analysis = analyzeShot(shot, samples);
    const seats = [...analysis.subjectSeats]
      .sort((left, right) => left.cx - right.cx)
      .slice(0, LAYOUT_EVIDENCE_MAX_SUBJECTS);
    const midSec = (shot.startSec + shot.endSec) / 2;
    const crowded = crowdedSourceShots.some(
      (source) => midSec >= source.startSec && midSec < source.endSec,
    );
    const notCoObserved =
      analysis.kind === "multi" && analysis.seats.length > analysis.subjectSeats.length;
    const untrusted =
      seats.length > 1 &&
      seats.some(
        (seat) =>
          seat.presence < SCENE_SUBJECT_MIN_PRESENCE || seat.h < SCENE_SUBJECT_MIN_FACE_HEIGHT,
      );
    const shares = subjectSpeechShares(seats, shot, samples, turns);
    return {
      startSec: shot.startSec,
      endSec: shot.endSec,
      content: shotShowsGraphics(shot, params.samples) ? "graphics" : "camera",
      group: crowded || notCoObserved || untrusted,
      facecam: clip.pinned ? true : sceneShowsFacecam(shot, samples, clip.facecam),
      subjects: seats.map(
        (seat, index): LayoutEvidenceSubject => ({
          id: `scene:${sceneIndex}:subject:${index}`,
          cx: unit(seat.cx),
          cy: unit(seat.cy),
          h: Math.min(1, seat.h),
          presence: unit(seat.presence),
          speechShare: shares[index] ?? null,
          track: subjectTrack(shot, samples, seat),
        }),
      ),
    };
  });
  return { facecam: clip.facecam, contentMotion: clip.contentMotion, scenes };
}

// ---------------------------------------------------------------------------
// Shots
// ---------------------------------------------------------------------------

/**
 * A cut a few frames inside either clip edge would flash a second layout on
 * the first or last frames; those frames join the neighbouring shot. Done on
 * shots before analysis, so tracks already span the final scene bounds.
 */
function absorbEdgeShots(shots: readonly Shot[]): Shot[] {
  const out = [...shots];
  const duration = (shot: Shot) => shot.endSec - shot.startSec;
  while (out.length > 1 && duration(out[0]!) < EDGE_SLIVER_SEC) {
    out.splice(0, 2, { startSec: out[0]!.startSec, endSec: out[1]!.endSec });
  }
  while (out.length > 1 && duration(out[out.length - 1]!) < EDGE_SLIVER_SEC) {
    const last = out.length - 1;
    out.splice(last - 1, 2, { startSec: out[last - 1]!.startSec, endSec: out[last]!.endSec });
  }
  return out;
}

/** Merges the shortest shot into its shorter neighbour until at most `max` remain. */
function capShotCount(shots: readonly Shot[], max: number): Shot[] {
  const out = [...shots];
  const duration = (shot: Shot | undefined) =>
    shot ? shot.endSec - shot.startSec : Number.POSITIVE_INFINITY;
  while (out.length > max) {
    let shortest = 0;
    for (let index = 1; index < out.length; index++) {
      if (duration(out[index]) < duration(out[shortest])) shortest = index;
    }
    const first =
      duration(out[shortest - 1]) <= duration(out[shortest + 1]) ? shortest - 1 : shortest;
    out.splice(first, 2, { startSec: out[first]!.startSec, endSec: out[first + 1]!.endSec });
  }
  return out;
}

function samplesIn(shot: Shot, samples: readonly MultiFaceSample[]): MultiFaceSample[] {
  return samples.filter((sample) => sample.t >= shot.startSec && sample.t < shot.endSec);
}

// ---------------------------------------------------------------------------
// Subjects
// ---------------------------------------------------------------------------

/**
 * Each seat's share of the scene's speech, from the visual active-speaker
 * map. Null for every seat when the scene has one seat, no speech, or no
 * speaker could be mapped to a face: speech is never attributed by guess.
 */
function subjectSpeechShares(
  seats: readonly ShotSeat[],
  shot: Shot,
  samples: readonly MultiFaceSample[],
  turns: readonly SpeakerTurn[],
): (number | null)[] {
  const unknown = seats.map(() => null);
  if (seats.length < 2) return unknown;
  const speech = speechShareInWindow([...turns], shot.startSec, shot.endSec);
  const totalSec = [...speech.values()].reduce((sum, value) => sum + value, 0);
  if (totalSec <= 0) return unknown;
  const seatBySpeaker = assignSeatsToSpeakers([...seats], shot, [...samples], [...turns]);
  if (seatBySpeaker.size === 0) return unknown;
  return seats.map((_, index) => {
    let seatSec = 0;
    for (const [speaker, seat] of seatBySpeaker) {
      if (seat === index) seatSec += speech.get(speaker) ?? 0;
    }
    return unit(seatSec / totalSec);
  });
}

/**
 * The seat's smoothed face centre over the scene, at most 24 keys, first
 * and last on the scene bounds. Zoom 1 with the face at the crop's middle
 * (headroom 0.5) makes the old crop track the raw face path; the plan frames
 * it per tile.
 */
function subjectTrack(
  shot: Shot,
  samples: readonly MultiFaceSample[],
  seat: ShotSeat,
): LayoutEvidenceTrackKey[] {
  if (shot.endSec - shot.startSec < SCENE_TRACK_MIN_SEC) return [];
  const path = cropTrackForSeat(shot, samples, seat, 1, 1, { headroomFrac: 0.5 });
  return evenlyKept(path, LAYOUT_EVIDENCE_MAX_TRACK_KEYS).map((key) => ({
    timeSec: key.timeSec,
    cx: unit(key.cxNorm),
    cy: unit(key.cyNorm),
  }));
}

/** At most `max` items, evenly spaced, always keeping the first and the last. */
function evenlyKept<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return Array.from(
    { length: max },
    (_, index) => items[Math.round((index * (items.length - 1)) / (max - 1))]!,
  );
}

// ---------------------------------------------------------------------------
// Facecam (ScreenShare and Gameplay)
// ---------------------------------------------------------------------------

/**
 * The clip's facecam and content motion.
 *
 * - A clip whose frame barely moves is a screen recording
 *   (`contentMotion: "static"`); its PiP rect is the facecam when a detected
 *   face sits inside it.
 * - On moving content the motion detector cannot see an inset, because the
 *   whole frame moves; the facecam is the face pinned near a side edge
 *   (`gameplayFacecam`).
 * - Too few PiP samples gives null motion and no facecam: a still face in a
 *   corner of unknown content could be a wide camera shot.
 */
function clipFacecam(
  pip: ScenePipDetection | null,
  samples: readonly MultiFaceSample[],
  threshold: number | undefined,
): ClipFacecam {
  if (!pip || pip.insufficientSamples || pip.movingPxFrac === null) {
    return { facecam: null, contentMotion: null, pinned: false };
  }
  if (!classifyScreencast(pip.movingPxFrac, threshold)) {
    const facecam = gameplayFacecam(samples);
    return { facecam, contentMotion: "moving", pinned: facecam !== null };
  }
  const rect = selectPipRect(pip.candidates);
  // The single-face confirmation reads one face per sample: the face inside
  // the rect when there is one, else the largest.
  const faceSamples = samples.map((sample) => ({
    t: sample.t,
    cx: (rect && sample.faces.find((face) => faceInside(face, rect)))?.cx ??
      largestFace(sample.faces)?.cx ??
      null,
  }));
  const facecam = rect && confirmsFaceInRect(faceSamples, rect) ? normalizedRect(rect) : null;
  return { facecam, contentMotion: "static", pinned: false };
}

/** A gameplay facecam face is at most this tall (a camera person fills more of the frame)... */
export const GAMEPLAY_FACECAM_MAX_FACE_HEIGHT = 0.2;
/** ...its centre stays within this distance of its median position... */
export const GAMEPLAY_FACECAM_MAX_SPREAD = 0.015;
/** ...in at least this share of the clip's samples... */
export const GAMEPLAY_FACECAM_MIN_PRESENCE = 0.6;
/**
 * ...with the centre this close to the left or right edge. Streamers pin the
 * inset to a corner or halfway up a side (the measured clip sits at y 0.54),
 * so the vertical position is free.
 */
export const GAMEPLAY_FACECAM_SIDE_ZONE = 0.25;
/** A face this far from the anchor in a sample is another face. */
const GAMEPLAY_FACECAM_MATCH_DISTANCE = 2 * GAMEPLAY_FACECAM_MAX_SPREAD;
/** The facecam rect spans this many face widths and face heights (a 4:3 inset around a square face). */
const GAMEPLAY_FACECAM_FACE_WIDTHS = 4;
const GAMEPLAY_FACECAM_FACE_HEIGHTS = 3;

/**
 * The facecam over moving content (fable-advice.md §3): one small face
 * pinned near a side edge for most of the clip. Position is judged over the
 * whole clip, so a face that holds still within one shot but moves across
 * a cut is not a facecam. Returns the face box expanded to a fixed 4:3
 * multiple, shifted inside the frame, or null.
 */
export function gameplayFacecam(samples: readonly MultiFaceSample[]): NormalizedRect | null {
  if (samples.length === 0) return null;
  const candidates = samples.map((sample) =>
    sample.faces.filter((face) => face.h <= GAMEPLAY_FACECAM_MAX_FACE_HEIGHT && inSideZone(face)),
  );
  const near = (face: DetectedFace, anchor: DetectedFace) =>
    Math.max(Math.abs(face.cx - anchor.cx), Math.abs(face.cy - anchor.cy)) <=
    GAMEPLAY_FACECAM_MATCH_DISTANCE;
  // The anchor is the corner face that most samples see again near the same spot.
  let anchor: DetectedFace | null = null;
  let anchorSupport = 0;
  for (const face of candidates.flat()) {
    const support = candidates.filter((faces) => faces.some((other) => near(other, face))).length;
    if (support > anchorSupport) {
      anchor = face;
      anchorSupport = support;
    }
  }
  if (!anchor || anchorSupport < GAMEPLAY_FACECAM_MIN_PRESENCE * samples.length) return null;
  const pinned = anchor;
  const matched = candidates.flatMap((faces) => {
    const hits = faces.filter((face) => near(face, pinned));
    return hits.length > 0 ? [nearest(hits, pinned)] : [];
  });
  const centre = { cx: median(matched.map((f) => f.cx)), cy: median(matched.map((f) => f.cy)) };
  const spread = median(
    matched.map((f) => Math.max(Math.abs(f.cx - centre.cx), Math.abs(f.cy - centre.cy))),
  );
  if (spread > GAMEPLAY_FACECAM_MAX_SPREAD || !inSideZone(centre)) return null;
  const w = Math.min(1, GAMEPLAY_FACECAM_FACE_WIDTHS * median(matched.map((f) => f.w)));
  const h = Math.min(1, GAMEPLAY_FACECAM_FACE_HEIGHTS * median(matched.map((f) => f.h)));
  return normalizedRect({
    x: Math.min(1 - w, Math.max(0, centre.cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, centre.cy - h / 2)),
    w,
    h,
  });
}

function inSideZone(point: { cx: number }): boolean {
  return Math.min(point.cx, 1 - point.cx) <= GAMEPLAY_FACECAM_SIDE_ZONE;
}

function nearest(faces: readonly DetectedFace[], to: DetectedFace): DetectedFace {
  const distance = (face: DetectedFace) => Math.hypot(face.cx - to.cx, face.cy - to.cy);
  return faces.reduce((best, face) => (distance(face) < distance(best) ? face : best));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function sceneShowsFacecam(
  shot: Shot,
  samples: readonly MultiFaceSample[],
  facecam: NormalizedRect | null,
): boolean {
  if (!facecam) return false;
  const inShot = samplesIn(shot, samples);
  // The inset is pinned for the whole clip; an unsampled moment keeps it.
  if (inShot.length === 0) return true;
  const withFace = inShot.filter((sample) =>
    sample.faces.some((face) => faceInside(face, facecam)),
  ).length;
  return withFace >= SCENE_FACECAM_MIN_SHARE * inShot.length;
}

function faceInside(face: DetectedFace, rect: PipRect | NormalizedRect): boolean {
  return (
    face.cx >= rect.x && face.cx <= rect.x + rect.w && face.cy >= rect.y && face.cy <= rect.y + rect.h
  );
}

function largestFace(faces: readonly DetectedFace[]): DetectedFace | undefined {
  return faces.reduce<DetectedFace | undefined>(
    (best, face) => (!best || face.w * face.h > best.w * best.h ? face : best),
    undefined,
  );
}

function normalizedRect(rect: PipRect): NormalizedRect | null {
  const x = unit(rect.x);
  const y = unit(rect.y);
  const w = Math.min(rect.w, 1 - x);
  const h = Math.min(rect.h, 1 - y);
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

function unit(value: number): number {
  return Math.min(1, Math.max(0, value));
}
