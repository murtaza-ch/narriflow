/**
 * Scene layout evidence (fable-advice.md §2.1, §3): facts about the footage
 * that the composition plan chooses and frames every layout from. Pure: no
 * FFmpeg, no detectors, no storage. The caller runs the multi-face, PiP and
 * scene-cut detectors over the analysed range and wraps this result in the
 * `Clip.layoutEvidence` envelope.
 *
 * Inputs are in seconds from the range start; scenes and track keys come out
 * in absolute source seconds (`originSec`). The evidence depends on the
 * source range only, never on the clip's cuts, layout preferences or scene
 * edits: the composition plan projects it through the cut plan. It reuses the old engine's shot, admission,
 * seat, speaker and track helpers, so a scene sees exactly what the old
 * engine saw; only the decision moved to `chooseSceneLayout`.
 */
import {
  type ClipLayoutEvidence,
  LAYOUT_EVIDENCE_MAX_DIVIDERS,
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
  filterAutomaticFaceSamples,
  type Shot,
  type ShotSeat,
  type SpeakerTurn,
  type SpeechWord,
  segmentShots,
  speechShareInWindow,
} from "./layout-engine";
import {
  classifyScreencast,
  confirmsFaceInRect,
  type PipCandidate,
  type PipRect,
  selectPipRect,
} from "./screen-layout";
import { shotDividers } from "./scene-dividers";
import type { DetectedFace, MultiFaceSample } from "./two-up";

/** `pip_detect.py`'s result for the clip. */
export interface ScenePipDetection {
  movingPxFrac: number | null;
  insufficientSamples: boolean;
  candidates: PipCandidate[];
}

export interface BuildSceneEvidenceParams {
  /** Multi-face detector samples, seconds from the range start. */
  samples: MultiFaceSample[];
  /** Source scene cuts, seconds from the range start. */
  sceneCuts: number[];
  /** Diarized words, seconds from the range start (`speechWordsFromUtterances`). */
  words: SpeechWord[];
  /** The analysed range's length. */
  durationSec: number;
  /** The range's start in source seconds (default 0): added to every scene bound and track key. */
  originSec: number;
  /** PiP detection, or null when it did not run. */
  pip: ScenePipDetection | null;
  /** `RenderConfig.pipMotionThreshold`; the calibrated default otherwise. */
  pipMotionThreshold?: number;
}

export type SceneEvidence = Pick<ClipLayoutEvidence, "facecam" | "contentMotion" | "scenes">;

/**
 * The clip's facecam. `pinned` marks one framed from the pinned face
 * (`pinnedFace`): a broadcast overlay, so a scene shows it even where the
 * detector briefly loses the face (a streamer looking down); only a loss of
 * `GAMEPLAY_FACECAM_OFF_MIN_SEC`, or a close-up of the streamer elsewhere in
 * the frame, turns it off (`facecamOffSamples`).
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
/**
 * In each sample, a face shorter than this share of the sample's tallest face
 * is a picture (a book cover, a slide photo, an audience behind the speaker),
 * not a person to frame. A book cover held by a speaker measures 0.26 of the
 * speaker's height; the smallest ratio between people sharing a shot is
 * about 0.55.
 */
export const SCENE_FACE_MIN_RELATIVE_HEIGHT = 0.4;
/**
 * ...and shorter than this share of the frame height. A host 0.15 tall beside
 * a large slide photo, or a far speaker in an over-the-shoulder shot, stays a
 * person. Accepted exposure: a person 0.07–0.12 tall beside a face at least
 * 2.5× taller is treated as background.
 */
export const SCENE_PICTURE_FACE_MAX_HEIGHT = 0.12;

/**
 * Builds the evidence's scenes plus the clip's facecam and content motion.
 * Returns null when detection cannot speak for the clip (no samples, or the
 * samples stop more than 3 s before the end); the caller records
 * `detection_unavailable`.
 *
 * Scenes are the range's shots, split at the source cuts (slivers a trim
 * leaves are absorbed later, by the plan).
 * Each scene carries up to four co-observed subjects, left
 * to right. A scene is a `group` when:
 * - its source shot shows more than four faces in a quarter of its samples;
 * - it has a face position (seat) that is not one of its subjects, as in a
 *   missed cut between two close-ups or a face never seen with the others.
 *   Seats are more than `SHOT_SEAT_GAP_NORM` apart, wider than any Fill's
 *   margin, so a Fill on the subjects would leave that face out;
 * - or a subject is too brief or too small to earn its own tile.
 * Each scene also carries its Dividers (`shotDividers`): the bars of a
 * composite source that persist over the scene's samples between two of its
 * subjects.
 *
 * Faces much smaller than the sample's tallest are pictures and never
 * subjects (`SCENE_FACE_MIN_RELATIVE_HEIGHT`, `SCENE_PICTURE_FACE_MAX_HEIGHT`).
 * The crowd count drops only pictures under `SCENE_SUBJECT_MIN_FACE_HEIGHT`,
 * so it never counts fewer faces than the subjects see. The static-screen
 * facecam still reads every admitted face, so a large slide photo cannot
 * hide it.
 */
export function buildSceneEvidence(params: BuildSceneEvidenceParams): SceneEvidence | null {
  const originSec = params.originSec ?? 0;
  const lastSample = params.samples.at(-1);
  if (params.durationSec <= 0 || !lastSample) return null;
  if (params.durationSec - lastSample.t > SCENE_EVIDENCE_MAX_TAIL_GAP_SEC) return null;

  const admitted = filterAutomaticFaceSamples(params.samples, {
    minStartScore: SCENE_FACE_MIN_START_SCORE,
    resetAtSecs: params.sceneCuts,
  });
  const samples = withoutPictureFaces(admitted, SCENE_PICTURE_FACE_MAX_HEIGHT);
  const present = withoutPictureFaces(admitted, SCENE_SUBJECT_MIN_FACE_HEIGHT);
  const shots = capShotCount(
    segmentShots(params.sceneCuts, params.durationSec),
    LAYOUT_EVIDENCE_MAX_SCENES,
  );
  // Crowds are judged per whole source shot, so a part of the shot that saw
  // only a few faces cannot hide the crowd the rest of the shot saw.
  const crowdedSourceShots = segmentShots(params.sceneCuts, params.durationSec).filter((shot) => {
    const inShot = samplesIn(shot, present);
    const crowded = inShot.filter(
      (sample) => sample.faces.length > SCENE_EVIDENCE_MAX_SUBJECT_FACES,
    ).length;
    return crowded > 0 && crowded >= SCENE_EVIDENCE_CROWD_MIN_SHARE * inShot.length;
  });
  const turns = buildSpeakerTurns(params.words);
  const clip = clipFacecam(params.pip, admitted, params.pipMotionThreshold);
  const camOff =
    clip.pinned && clip.facecam
      ? facecamOffSamples(admitted, clip.facecam, params.durationSec)
      : null;

  const scenes = shots.map((shot, sceneIndex): LayoutEvidenceScene => {
    const analysis = analyzeShot(shot, samples);
    const seats = [...analysis.subjectSeats]
      .sort((left, right) => left.cx - right.cx)
      .slice(0, LAYOUT_EVIDENCE_MAX_SUBJECTS);
    const midSec = (shot.startSec + shot.endSec) / 2;
    const crowded = crowdedSourceShots.some(
      (source) => midSec >= source.startSec && midSec < source.endSec,
    );
    const unseated = analysis.seats.length > analysis.subjectSeats.length;
    const untrusted =
      seats.length > 1 &&
      seats.some(
        (seat) =>
          seat.presence < SCENE_SUBJECT_MIN_PRESENCE || seat.h < SCENE_SUBJECT_MIN_FACE_HEIGHT,
      );
    const paths = seats.map((seat) => facePath(shot, samples, seat));
    const shares = subjectSpeechShares(seats, shot, samples, turns);
    const subjects = seats.map(
      (seat, index): LayoutEvidenceSubject => ({
        id: `scene:${sceneIndex}:subject:${index}`,
        cx: unit(seat.cx),
        cy: unit(seat.cy),
        h: Math.min(1, seat.h),
        presence: unit(seat.presence),
        speechShare: shares[index] ?? null,
        track: subjectTrack(shot, paths[index]!, originSec),
      }),
    );
    return {
      startSec: shot.startSec + originSec,
      endSec: shot.endSec + originSec,
      group: crowded || unseated || untrusted,
      facecam: camOff
        ? sceneShowsPinnedFacecam(shot, admitted, camOff)
        : sceneShowsFacecam(shot, admitted, clip.facecam),
      subjects,
      // Seams and face centres are both fractions of the full source width.
      dividers: shotDividers(
        samplesIn(shot, samples).map((sample) => sample.seams),
        subjects.map((subject) => subject.cx),
      ).slice(0, LAYOUT_EVIDENCE_MAX_DIVIDERS),
    };
  });
  return { facecam: clip.facecam, contentMotion: clip.contentMotion, scenes };
}

// ---------------------------------------------------------------------------
// Shots
// ---------------------------------------------------------------------------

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

/**
 * Each sample without its picture faces: those under both
 * `SCENE_FACE_MIN_RELATIVE_HEIGHT` of its tallest face and `maxHeight`.
 */
export function withoutPictureFaces(
  samples: readonly MultiFaceSample[],
  maxHeight: number,
): MultiFaceSample[] {
  return samples.map((sample) => {
    const tallest = Math.max(0, ...sample.faces.map((face) => face.h));
    const faces = sample.faces.filter(
      (face) => face.h >= SCENE_FACE_MIN_RELATIVE_HEIGHT * tallest || face.h >= maxHeight,
    );
    return faces.length === sample.faces.length ? sample : { ...sample, faces };
  });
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

type FacePath = ReturnType<typeof cropTrackForSeat>;

/**
 * The seat's smoothed face centre over the shot, in seconds from the range
 * start, first and last key on the shot bounds. Zoom 1 with the face at the
 * crop's middle (headroom 0.5) makes the old crop track the raw face path;
 * the plan frames it per tile.
 */
function facePath(shot: Shot, samples: readonly MultiFaceSample[], seat: ShotSeat): FacePath {
  return cropTrackForSeat(shot, samples, seat, 1, 1, { headroomFrac: 0.5 });
}

/** The face path in source seconds, at most 24 keys; none for a scene under `SCENE_TRACK_MIN_SEC`. */
function subjectTrack(shot: Shot, path: FacePath, originSec: number): LayoutEvidenceTrackKey[] {
  if (shot.endSec - shot.startSec < SCENE_TRACK_MIN_SEC) return [];
  return evenlyKept(path, LAYOUT_EVIDENCE_MAX_TRACK_KEYS).map((key) => ({
    timeSec: key.timeSec + originSec,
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
 *   face sits inside it. When the clip's pinned face (`pinnedFace`) sits
 *   inside that confirmed rect, the face's own rect replaces the blob rect,
 *   which can be loose (it sees a moving region, not the inset's border). The
 *   face rule never runs alone on static content: a still speaker at the
 *   side of a static camera shot has no PiP rect and gets no facecam.
 * - On moving content the motion detector cannot see an inset, because the
 *   whole frame moves; the facecam is the pinned face (`gameplayFacecam`).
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
  if (!rect || !confirmsFaceInRect(faceSamples, rect)) {
    return { facecam: null, contentMotion: "static", pinned: false };
  }
  const face = pinnedFace(samples);
  if (face && faceInside(face.centre, rect)) {
    return { facecam: face.rect, contentMotion: "static", pinned: true };
  }
  return { facecam: normalizedRect(rect), contentMotion: "static", pinned: false };
}

/** A facecam face is at most this tall (a camera person fills more of the frame)... */
export const GAMEPLAY_FACECAM_MAX_FACE_HEIGHT = 0.2;
/** ...is seen in at least this share of the clip's samples... */
export const GAMEPLAY_FACECAM_MIN_PRESENCE = 0.6;
/**
 * ...with the centre this close to the left or right edge. Streamers pin the
 * inset to a corner or halfway up a side (the measured clip sits at y 0.54),
 * so the vertical position is free.
 */
export const GAMEPLAY_FACECAM_SIDE_ZONE = 0.25;
/**
 * A face matches the anchor when its centre is within this many of the
 * anchor's face widths across and face heights down. A streamer leans and
 * drifts by most of a face width inside the inset; a fixed distance missed
 * him in one 30 s clip in six.
 */
export const GAMEPLAY_FACECAM_MATCH_FACE_SIZES = 1;
/**
 * No facecam when another face at least `SCENE_SUBJECT_MIN_FACE_HEIGHT` tall,
 * with its centre outside the facecam rect, is seen in this share of the
 * samples: the clip shows people (a two-shot, a guest), not one streamer over
 * a game. A face taller than `GAMEPLAY_FACECAM_MAX_FACE_HEIGHT` counts only in
 * a sample that also shows a face in the rect; alone it is a close-up (the
 * stream switched to a full-screen cam), which turns the cam off where it
 * shows instead (`facecamOffSamples`).
 */
export const GAMEPLAY_FACECAM_MAX_OTHER_FACE_SHARE = 0.25;
/**
 * On a pinned facecam, the cam is off only where no face sits in its rect
 * for this long, measured between the cam faces on either side. Shorter
 * losses are the streamer looking down or turning away.
 */
export const GAMEPLAY_FACECAM_OFF_MIN_SEC = 10;
/**
 * The facecam rect spans this many face widths and face heights (about a 4:3
 * inset around a square face). 3.8 rather than 4 keeps the face whole in 98.7%
 * of a real stream's cam samples and frames it larger.
 */
const GAMEPLAY_FACECAM_FACE_WIDTHS = 3.8;
const GAMEPLAY_FACECAM_FACE_HEIGHTS = 3;
/** Anchor candidates come from at most this many evenly spaced samples; support counts every sample. */
const GAMEPLAY_FACECAM_ANCHOR_SAMPLES = 256;

/**
 * The facecam over moving content (fable-advice.md §3): the clip's only
 * persistent face, small and near a side edge. Returns the face box expanded
 * to a fixed 4:3 multiple, shifted inside the frame, or null.
 */
export function gameplayFacecam(samples: readonly MultiFaceSample[]): NormalizedRect | null {
  return pinnedFace(samples)?.rect ?? null;
}

interface PinnedFace {
  rect: NormalizedRect;
  /** The matched faces' median centre. */
  centre: { cx: number; cy: number };
}

/**
 * The anchor is the face that most samples see again within one face size
 * of it (`GAMEPLAY_FACECAM_MATCH_FACE_SIZES`); a tie goes to the taller face,
 * then the leftmost, then the topmost, so detector order never decides.
 * Candidates come from evenly spaced samples (`GAMEPLAY_FACECAM_ANCHOR_SAMPLES`);
 * support counts every sample. The match is relative, so a cam of any size
 * may drift by most of a face. Position is judged over the whole clip, so a
 * face that holds still within one shot but moves across a cut is not pinned.
 *
 * The faces are matched once more around the anchor matches' median centre
 * and size, so an anchor at the edge of the drift does not skew the cam.
 * Presence, size and side zone are judged on these re-matched faces (their
 * share and medians), and no other person may be seen often outside the
 * cam's rect (`GAMEPLAY_FACECAM_MAX_OTHER_FACE_SHARE`); a close-up is
 * another person only when the cam face is seen with it.
 */
function pinnedFace(samples: readonly MultiFaceSample[]): PinnedFace | null {
  if (samples.length === 0) return null;
  const minSupport = GAMEPLAY_FACECAM_MIN_PRESENCE * samples.length;
  let anchor: FaceBox | null = null;
  let anchorSupport = 0;
  for (const sample of evenlyKept(samples, GAMEPLAY_FACECAM_ANCHOR_SAMPLES)) {
    for (const face of sample.faces) {
      const support = supportOf(samples, face);
      if (support > anchorSupport || (support === anchorSupport && anchor && precedes(face, anchor))) {
        anchor = face;
        anchorSupport = support;
      }
    }
  }
  if (!anchor || anchorSupport < minSupport) return null;
  const first = matchedFaces(samples, anchor);
  const cam = matchedFaces(samples, {
    cx: median(first.map((f) => f.cx)),
    cy: median(first.map((f) => f.cy)),
    w: median(first.map((f) => f.w)),
    h: median(first.map((f) => f.h)),
  });
  if (cam.length < minSupport) return null;
  const centre = { cx: median(cam.map((f) => f.cx)), cy: median(cam.map((f) => f.cy)) };
  const faceH = median(cam.map((f) => f.h));
  if (faceH > GAMEPLAY_FACECAM_MAX_FACE_HEIGHT || !inSideZone(centre)) return null;
  const w = Math.min(1, GAMEPLAY_FACECAM_FACE_WIDTHS * median(cam.map((f) => f.w)));
  const h = Math.min(1, GAMEPLAY_FACECAM_FACE_HEIGHTS * faceH);
  const rect = normalizedRect({
    x: Math.min(1 - w, Math.max(0, centre.cx - w / 2)),
    y: Math.min(1 - h, Math.max(0, centre.cy - h / 2)),
    w,
    h,
  });
  if (!rect) return null;
  let others = 0;
  for (const sample of samples) {
    const camSeen = sample.faces.some((face) => faceInside(face, rect));
    if (sample.faces.some((face) => isRival(face, rect, camSeen))) others++;
  }
  if (others >= GAMEPLAY_FACECAM_MAX_OTHER_FACE_SHARE * samples.length) return null;
  return { rect, centre };
}

type FaceBox = Pick<DetectedFace, "cx" | "cy" | "w" | "h">;

/**
 * Another person beside the cam: a subject-sized face centred outside the rect. A close-up (taller than
 * `GAMEPLAY_FACECAM_MAX_FACE_HEIGHT`) is a rival only when the same sample also shows a face in the rect: seen
 * together with the cam it is someone else, while alone it is the stream's full-screen switch.
 */
function isRival(face: FaceBox, rect: NormalizedRect, camSeen: boolean): boolean {
  return (
    face.h >= SCENE_SUBJECT_MIN_FACE_HEIGHT &&
    (face.h <= GAMEPLAY_FACECAM_MAX_FACE_HEIGHT || camSeen) &&
    !faceInside(face, rect)
  );
}

function nearAnchor(face: FaceBox, anchor: FaceBox): boolean {
  return (
    Math.abs(face.cx - anchor.cx) <= GAMEPLAY_FACECAM_MATCH_FACE_SIZES * anchor.w &&
    Math.abs(face.cy - anchor.cy) <= GAMEPLAY_FACECAM_MATCH_FACE_SIZES * anchor.h
  );
}

/** The number of samples with a face near the anchor. */
function supportOf(samples: readonly MultiFaceSample[], anchor: FaceBox): number {
  let support = 0;
  for (const sample of samples) {
    for (const face of sample.faces) {
      if (nearAnchor(face, anchor)) {
        support++;
        break;
      }
    }
  }
  return support;
}

/** The anchor tie-break: taller, then left, then top. */
function precedes(face: FaceBox, other: FaceBox): boolean {
  if (face.h !== other.h) return face.h > other.h;
  if (face.cx !== other.cx) return face.cx < other.cx;
  return face.cy < other.cy;
}

/** Each sample's nearest face near the anchor. */
function matchedFaces(samples: readonly MultiFaceSample[], anchor: FaceBox): FaceBox[] {
  return samples.flatMap((sample) => {
    const hits = sample.faces.filter((face) => nearAnchor(face, anchor));
    return hits.length > 0 ? [nearest(hits, anchor)] : [];
  });
}

function inSideZone(point: { cx: number }): boolean {
  return Math.min(point.cx, 1 - point.cx) <= GAMEPLAY_FACECAM_SIDE_ZONE;
}

function nearest(faces: readonly DetectedFace[], to: FaceBox): DetectedFace {
  const distance = (face: FaceBox) => Math.hypot(face.cx - to.cx, face.cy - to.cy);
  return faces.reduce((best, face) => (distance(face) < distance(best) ? face : best));
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * The samples where a pinned facecam is off, independent of cuts:
 * - each sample with no face in the rect and a close-up (a face taller than
 *   `GAMEPLAY_FACECAM_MAX_FACE_HEIGHT`) elsewhere: the stream switched to a
 *   full-screen cam, however briefly;
 * - each run of samples with no face in the rect that lasts at least
 *   `GAMEPLAY_FACECAM_OFF_MIN_SEC`, measured from the cam face before it to
 *   the cam face after it (the range bounds at its ends). Shorter plain
 *   misses are the streamer looking down.
 */
function facecamOffSamples(
  samples: readonly MultiFaceSample[],
  facecam: NormalizedRect,
  durationSec: number,
): Set<MultiFaceSample> {
  const off = new Set<MultiFaceSample>();
  const shows = samples.map((sample) => sample.faces.some((face) => faceInside(face, facecam)));
  let index = 0;
  while (index < samples.length) {
    if (shows[index]) {
      index++;
      continue;
    }
    let end = index;
    while (end + 1 < samples.length && !shows[end + 1]) end++;
    const fromSec = samples[index - 1]?.t ?? 0;
    const toSec = samples[end + 1]?.t ?? durationSec;
    const long = toSec - fromSec >= GAMEPLAY_FACECAM_OFF_MIN_SEC;
    for (let at = index; at <= end; at++) {
      const sample = samples[at]!;
      if (long || sample.faces.some((face) => face.h > GAMEPLAY_FACECAM_MAX_FACE_HEIGHT)) {
        off.add(sample);
      }
    }
    index = end + 1;
  }
  return off;
}

/** A pinned facecam shows in a scene unless half its samples fall where the cam is off. */
function sceneShowsPinnedFacecam(
  shot: Shot,
  samples: readonly MultiFaceSample[],
  off: ReadonlySet<MultiFaceSample>,
): boolean {
  const inShot = samplesIn(shot, samples);
  const offCount = inShot.filter((sample) => off.has(sample)).length;
  // An unsampled moment keeps the cam.
  return inShot.length === 0 || offCount < SCENE_FACECAM_MIN_SHARE * inShot.length;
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

function faceInside(face: { cx: number; cy: number }, rect: PipRect | NormalizedRect): boolean {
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
