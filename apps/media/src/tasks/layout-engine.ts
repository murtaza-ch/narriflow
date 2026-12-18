/**
 * Shot, seat, speaker and track helpers behind scene layout evidence
 * (`scene-evidence.ts`). Pure: no FFmpeg, no detectors, no storage.
 *
 * Inputs are on the analysed range's timeline (seconds from the range start,
 * never the clip's cuts): multi-face detector samples, scene cuts, and
 * diarized words (`speechWordsFromUtterances` owns the source-absolute to
 * range-relative conversion). Shots, not global face clusters: a multicam source
 * cuts between a wide frame and close-ups, so a face's cx in one shot says
 * nothing about the next. Each shot is analysed on its own; the layout
 * decision lives in composition-plan's `chooseSceneLayout`.
 */
import { FACE_FRAME_HEADROOM_FRACTION, type FrameFaceOptions } from "@narriflow/composition-plan";
import type { TranscriptUtterance } from "@narriflow/validators";
import type { DetectedFace, MultiFaceSample } from "./two-up";

// ---------------------------------------------------------------------------
// Speech timebase conversion + turns
// ---------------------------------------------------------------------------

/** One diarized word, in seconds from the analysed range's start. */
export interface SpeechWord {
  startSec: number;
  endSec: number;
  speaker: string;
}

/** One merged speaking turn, in seconds from the analysed range's start. */
export interface SpeakerTurn {
  speaker: string;
  startSec: number;
  endSec: number;
}

/**
 * Flattens utterances' words into `SpeechWord`s relative to the analysed
 * range. Utterance/word times are SOURCE-ABSOLUTE seconds; detector samples
 * and shots run from the range start. This is the single conversion point.
 * Words are never retimed through the clip's cuts: evidence describes the
 * footage, not the edit. Words outside the range are dropped or clamped.
 * Callers pass the source transcript, never the clip's caption slice, so
 * speech in the padding counts.
 * Utterances with no word timings contribute the utterance span itself as
 * one pseudo-word so diarization-only transcripts still produce turns.
 */
export function speechWordsFromUtterances(
  utterances: TranscriptUtterance[],
  rangeStartSec: number,
  rangeEndSec: number,
): SpeechWord[] {
  const out: SpeechWord[] = [];
  const push = (startSec: number, endSec: number, speaker: string) => {
    const s = Math.max(startSec, rangeStartSec);
    const e = Math.min(endSec, rangeEndSec);
    if (e <= s) return;
    out.push({ startSec: s - rangeStartSec, endSec: e - rangeStartSec, speaker });
  };
  for (const utterance of utterances) {
    const speaker = utterance.speakerLabel;
    if (utterance.words.length > 0) {
      for (const word of utterance.words) push(word.startSec, word.endSec, speaker);
    } else {
      push(utterance.startSec, utterance.endSec, speaker);
    }
  }
  out.sort((a, b) => a.startSec - b.startSec);
  return out;
}

export interface BuildSpeakerTurnsOptions {
  /** Same-speaker words further apart than this start a new turn. */
  maxGapSec?: number;
  /** Turns shorter than this (backchannels — "mm-hmm", "right") are dropped
   *  entirely rather than merged: a dropped backchannel must not extend a
   *  neighbor turn across a real boundary. */
  minTurnSec?: number;
}

const TURNS_DEFAULTS: Required<BuildSpeakerTurnsOptions> = {
  maxGapSec: 1.0,
  minTurnSec: 0.8,
};

/** Merges consecutive same-speaker words into speaking turns, dropping
 *  sub-`minTurnSec` backchannels so they can never flip a layout. After the
 *  drop, adjacent same-speaker turns re-merge across the removed gap — a
 *  "mm-hmm" interjection must not split the interrupted speaker's turn in
 *  two any more than it should count as a turn itself. */
export function buildSpeakerTurns(
  words: SpeechWord[],
  options: BuildSpeakerTurnsOptions = {},
): SpeakerTurn[] {
  const { maxGapSec, minTurnSec } = { ...TURNS_DEFAULTS, ...options };
  const merge = (input: SpeakerTurn[]): SpeakerTurn[] => {
    const out: SpeakerTurn[] = [];
    for (const turn of input) {
      const last = out[out.length - 1];
      if (
        last &&
        last.speaker === turn.speaker &&
        turn.startSec - last.endSec <= maxGapSec
      ) {
        last.endSec = Math.max(last.endSec, turn.endSec);
      } else {
        out.push({ ...turn });
      }
    }
    return out;
  };
  const raw = merge(
    words.map((w) => ({ speaker: w.speaker, startSec: w.startSec, endSec: w.endSec })),
  );
  return merge(raw.filter((t) => t.endSec - t.startSec >= minTurnSec));
}

// ---------------------------------------------------------------------------
// Shots
// ---------------------------------------------------------------------------

export interface Shot {
  startSec: number;
  endSec: number;
}

/** Splits `[0, durationSec]` into shots at the given scene-cut times
 *  (edited clip-relative). Source cuts are editorial facts and never merge. */
export function segmentShots(
  sceneCuts: number[],
  durationSec: number,
): Shot[] {
  if (durationSec <= 0) return [];
  const sorted = [...new Set(sceneCuts.map((timeSec) => timeSec.toFixed(6)))]
    .map(Number)
    .filter((t) => t > 0 && t < durationSec)
    .sort((a, b) => a - b);
  const boundaries = [0, ...sorted];
  return boundaries.map((start, i) => ({
    startSec: start,
    endSec: i + 1 < boundaries.length ? boundaries[i + 1]! : durationSec,
  }));
}

export interface FilterAutomaticFaceSamplesOptions {
  /** YuNet scores below this do not start a new automatic framing track. */
  minStartScore?: number;
  /** A weaker detection may continue a recently high-confidence track. */
  minContinuationScore?: number;
  /** A continuation must remain close to the last accepted face center. */
  maxContinuationDistance?: number;
  /** A track expires after this detector gap. */
  maxContinuationGapSec?: number;
  /** Known source cuts reset admission tracks. */
  resetAtSecs?: readonly number[];
}

const FACE_ADMISSION_DEFAULTS: Omit<
  Required<FilterAutomaticFaceSamplesOptions>,
  "resetAtSecs"
> = {
  minStartScore: 0.85,
  minContinuationScore: 0.6,
  maxContinuationDistance: 0.12,
  maxContinuationGapSec: 0.75,
};

/**
 * Admits faces before any automatic framing decision. A strong face can open
 * a track. A weaker face only survives when it continues that recent track.
 * This rejects static false positives such as signs or posters without
 * encoding anything about their location or appearance.
 */
export function filterAutomaticFaceSamples(
  samples: readonly MultiFaceSample[],
  options: FilterAutomaticFaceSamplesOptions = {},
): MultiFaceSample[] {
  const settings = { ...FACE_ADMISSION_DEFAULTS, ...options };
  const tracks: Array<{ face: DetectedFace; t: number }> = [];
  // Match the face detector's millisecond observation timestamps. Otherwise
  // a cut at 14.933333 resets tracks one sample after the new shot's 14.933
  // detection and discards a valid lower-confidence continuation. Shot
  // boundaries themselves retain source-frame precision.
  const resets = [...(options.resetAtSecs ?? [])]
    .map((timeSec) => Number(timeSec.toFixed(3)))
    .sort((a, b) => a - b);
  let resetIndex = 0;
  return samples.map((sample) => {
    while (resetIndex < resets.length && sample.t >= resets[resetIndex]!) {
      tracks.length = 0;
      resetIndex += 1;
    }
    const activeTracks = tracks.filter(
      (track) => sample.t - track.t <= settings.maxContinuationGapSec,
    );
    const faces = sample.faces.filter((face) => {
      const continuation = activeTracks.some(
        (track) =>
          Math.hypot(face.cx - track.face.cx, face.cy - track.face.cy) <=
          settings.maxContinuationDistance,
      );
      return (
        face.score >= settings.minStartScore ||
        (face.score >= settings.minContinuationScore && continuation)
      );
    });
    for (const face of faces) {
      const existing = tracks.find(
        (track) =>
          sample.t - track.t <= settings.maxContinuationGapSec &&
          Math.hypot(face.cx - track.face.cx, face.cy - track.face.cy) <=
            settings.maxContinuationDistance,
      );
      if (existing) {
        existing.face = face;
        existing.t = sample.t;
      } else {
        tracks.push({ face, t: sample.t });
      }
    }
    return { t: sample.t, faces, seams: sample.seams };
  });
}

// ---------------------------------------------------------------------------
// Per-shot face analysis
// ---------------------------------------------------------------------------

/** One stable face position ("seat") within a single shot. All values are
 *  medians over the shot's samples, normalized 0..1 against the source. */
export interface ShotSeat {
  cx: number;
  cy: number;
  /** Median face height (normalized to source height). */
  h: number;
  /** Fraction of the shot's samples this seat appeared in. */
  presence: number;
}

export type ShotKind = "solo" | "multi" | "none";

export interface ShotAnalysis {
  shot: Shot;
  kind: ShotKind;
  /** Sorted by descending face size. Empty iff kind === "none". A seat that
   *  is not in `subjectSeats` (a missed cut's other close-up, a face never
   *  seen with the others) makes the scene evidence call the shot a group. */
  seats: ShotSeat[];
  /** Stable, simultaneously observed people available to explicit scene
   * layouts. Left-to-right order is deterministic within this shot. */
  subjectSeats: ShotSeat[];
  sampleCount: number;
}

export interface AnalyzeShotOptions {
  /** cx gap beyond which two faces in one shot count as separate seats. */
  seatGapNorm?: number;
  /** A seat present in fewer than this fraction of the shot's samples is
   *  discarded as a false positive / walk-through. */
  minSeatPresence?: number;
  /** Below this face-count fraction the shot is "none" even if a stray
   *  sample saw something. */
  minFaceSampleFraction?: number;
  /** Co-occurrence floor (adversarial review C1): a shot only counts as
   *  "multi" when at least this fraction of its face-bearing samples saw
   *  TWO OR MORE faces AT ONCE. Without this, a run of alternating
   *  one-face close-ups (a missed camera cut) clusters into two seats with
   *  ~0.5 presence each and renders as a two-up of two crops of the SAME
   *  frame — one tile the speaker, the other their empty chair. Mirrors
   *  the co-occurrence rule used by the explicit Split evidence analyzer
   *  (`classifyOne` in two-up.ts). */
  minCoOccurrence?: number;
}

/** Faces in one shot further apart than this, as a share of the frame width, sit in different seats. */
export const SHOT_SEAT_GAP_NORM = 0.12;

const ANALYZE_DEFAULTS: Required<AnalyzeShotOptions> = {
  seatGapNorm: SHOT_SEAT_GAP_NORM,
  minSeatPresence: 0.35,
  minFaceSampleFraction: 0.4,
  minCoOccurrence: 0.5,
};

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Derives up to four face anchors from samples that observed those faces at
 * the same time. Choosing a supported count before clustering prevents one
 * person moving across the frame from becoming several layout subjects.
 */
function cooccurringSubjectSeats(
  samples: MultiFaceSample[],
  samplesWithFaces: number,
  minCoOccurrence: number,
): ShotSeat[] {
  let count = 1;
  for (let candidate = 2; candidate <= 4; candidate++) {
    const cooccurring = samples.filter(
      (sample) => sample.faces.length >= candidate,
    ).length;
    if (cooccurring / samplesWithFaces < minCoOccurrence) break;
    count = candidate;
  }
  if (count === 1) return [];

  const frames = samples
    .filter((sample) => sample.faces.length >= count)
    .map((sample) =>
      [...sample.faces]
        .sort((left, right) => right.w * right.h - left.w * left.h)
        .slice(0, count)
        .sort((left, right) => left.cx - right.cx),
    );
  return Array.from({ length: count }, (_, index) => {
    const faces = frames.map((frame) => frame[index]!);
    return {
      cx: median(faces.map((face) => face.cx)),
      cy: median(faces.map((face) => face.cy)),
      h: median(faces.map((face) => face.h)),
      presence: frames.length / samples.length,
    };
  });
}

/**
 * Classifies one shot from the detector samples inside its window. Seats are
 * formed by 1-D cx clustering WITHIN the shot only (per the two-up spike's
 * finding that cluster positions are only stable within a shot): faces
 * across the shot's samples are sorted by cx and split wherever the gap to
 * the previous face exceeds `seatGapNorm`, then each group must clear a
 * presence floor to survive as a seat.
 */
export function analyzeShot(
  shot: Shot,
  samples: MultiFaceSample[],
  options: AnalyzeShotOptions = {},
): ShotAnalysis {
  const { seatGapNorm, minSeatPresence, minFaceSampleFraction, minCoOccurrence } = {
    ...ANALYZE_DEFAULTS,
    ...options,
  };

  const inShot = samples.filter(
    (s) => s.t >= shot.startSec && s.t < shot.endSec,
  );
  const sampleCount = inShot.length;
  if (sampleCount === 0) {
    return { shot, kind: "none", seats: [], subjectSeats: [], sampleCount };
  }

  const allFaces: DetectedFace[] = inShot.flatMap((s) => s.faces);
  const samplesWithFaces = inShot.filter((s) => s.faces.length > 0).length;
  if (
    allFaces.length === 0 ||
    samplesWithFaces / sampleCount < minFaceSampleFraction
  ) {
    return { shot, kind: "none", seats: [], subjectSeats: [], sampleCount };
  }

  // Co-occurrence gate (C1): "multi" demands both faces on screen AT THE
  // SAME TIME in a real share of samples — computed up front so the seat
  // clustering below can't turn temporally-disjoint close-ups into seats.
  const multiFaceSampleCount = inShot.filter((s) => s.faces.length >= 2).length;
  const coOccurs = multiFaceSampleCount / samplesWithFaces >= minCoOccurrence;

  // 1-D gap clustering by cx within the shot.
  const sorted = [...allFaces].sort((a, b) => a.cx - b.cx);
  const groups: DetectedFace[][] = [[sorted[0]!]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const face = sorted[i]!;
    if (face.cx - prev.cx > seatGapNorm) {
      groups.push([face]);
    } else {
      groups[groups.length - 1]!.push(face);
    }
  }

  const seats: ShotSeat[] = groups
    .map((faces) => ({
      cx: median(faces.map((f) => f.cx)),
      cy: median(faces.map((f) => f.cy)),
      h: median(faces.map((f) => f.h)),
      presence: Math.min(1, faces.length / sampleCount),
    }))
    .filter((seat) => seat.presence >= minSeatPresence)
    .sort((a, b) => b.h - a.h);

  if (seats.length === 0) {
    return { shot, kind: "none", seats: [], subjectSeats: [], sampleCount };
  }
  if (seats.length > 1 && !coOccurs) {
    // Two-plus lateral positions but rarely on screen together: this is a
    // missed camera cut alternating between close-ups, not a two-shot.
    // Demote to solo on the most-present seat, never a two-up of one
    // person's face and their empty chair. The other seats stay listed, so
    // the caller can tell the shot has faces outside its subject.
    const dominant = [...seats].sort((a, b) => b.presence - a.presence)[0]!;
    return {
      shot,
      kind: "solo",
      seats,
      subjectSeats: [dominant],
      sampleCount,
    };
  }
  const kind = seats.length === 1 ? "solo" : "multi";
  const cooccurringSubjects = coOccurs
    ? cooccurringSubjectSeats(inShot, samplesWithFaces, minCoOccurrence)
    : [];
  return {
    shot,
    kind,
    seats,
    subjectSeats:
      cooccurringSubjects.length > 0 ? cooccurringSubjects : [seats[0]!],
    sampleCount,
  };
}

// ---------------------------------------------------------------------------
// Speaker -> seat mapping (visual active-speaker signal x diarization)
// ---------------------------------------------------------------------------

export interface AssignSeatsOptions {
  /** Minimum ratio-of-mean-activity margin between a speaker's best and
   *  second-best seat for the assignment to count. */
  minMargin?: number;
  /** Minimum evidence samples (per speaker, on their best seat) — below
   *  this the mapping is refused rather than guessed. */
  minSamples?: number;
  /** Minimum mean activity on a speaker's best seat. Below it no face on
   *  screen is talking, so the voice is off screen (a narrator over a photo
   *  or a projection) and the speaker maps to no seat. */
  minActivity?: number;
  /** Small constant added to the upper-face normalizer so a perfectly
   *  still head can't divide by ~zero. */
  normalizerEps?: number;
}

/**
 * The liveness floor for a speaker's best seat, as mean `m / (fm + 0.01)`.
 * Calibrated on 30 eye-checked samples (.scratch/autoframing-vs-opus/
 * speaker-activity-v1.md): the 18 correct maps sit at 0.574 and up, and 4 of
 * the 5 wrong ones (a narrator or stage voice on a still face) at 0.424 and
 * below. 0.5 is the midpoint of that gap. The fifth wrong one (1.110) is a
 * moving face, which activity cannot tell apart.
 */
export const SPEAKER_SEAT_MIN_ACTIVITY = 0.5;

const ASSIGN_DEFAULTS: Required<AssignSeatsOptions> = {
  minMargin: 1.25,
  minSamples: 8,
  minActivity: SPEAKER_SEAT_MIN_ACTIVITY,
  normalizerEps: 0.01,
};

/**
 * Maps diarized speaker labels to seats within ONE multi-face shot by
 * correlating each seat's head-motion-normalized mouth activity
 * (`m / (fm + eps)` — see reframe_detect.py) with when each speaker is
 * diarized as talking. Aggregates over ALL of a speaker's turn-active
 * samples in the shot — per-sample the visual signal is noisy (a listener's
 * nod can out-churn a talker for a second), but over a full turn the real
 * talker's seat wins by a wide margin (measured ~1.6x on real two-host
 * footage).
 *
 * Only samples where EXACTLY ONE speaker is diarized active contribute —
 * crosstalk samples can't attribute activity to a seat. Assignments are
 * greedy by margin and one-to-one; a speaker whose margin or evidence is
 * too thin, or whose best seat is too still to be talking
 * (`SPEAKER_SEAT_MIN_ACTIVITY`), simply doesn't get a seat; callers retain the shot's observed
 * topology rather than guessing a speaker crop.
 */
export function assignSeatsToSpeakers(
  seats: ShotSeat[],
  shot: Shot,
  samples: MultiFaceSample[],
  turns: SpeakerTurn[],
  options: AssignSeatsOptions = {},
): Map<string, number> {
  const { minMargin, minSamples, minActivity, normalizerEps } = {
    ...ASSIGN_DEFAULTS,
    ...options,
  };
  const out = new Map<string, number>();
  if (seats.length < 2) return out;

  const activeSpeakerAt = (t: number): string | null => {
    let active: string | null = null;
    for (const turn of turns) {
      if (t >= turn.startSec && t <= turn.endSec) {
        if (active !== null && active !== turn.speaker) return null; // crosstalk
        active = turn.speaker;
      }
    }
    return active;
  };

  // evidence[speaker][seatIndex] = list of activity ratios
  const evidence = new Map<string, number[][]>();
  for (const sample of samples) {
    if (sample.t < shot.startSec || sample.t >= shot.endSec) continue;
    const speaker = activeSpeakerAt(sample.t);
    if (!speaker) continue;
    for (const face of sample.faces) {
      if (face.m == null || face.fm == null) continue;
      // Nearest seat by cx, within the same tolerance seat clustering used.
      let best = -1;
      let bestDist = Infinity;
      for (let i = 0; i < seats.length; i++) {
        const dist = Math.abs(face.cx - seats[i]!.cx);
        if (dist < bestDist) {
          bestDist = dist;
          best = i;
        }
      }
      if (best === -1 || bestDist > SHOT_SEAT_GAP_NORM) continue;
      let rows = evidence.get(speaker);
      if (!rows) {
        rows = seats.map(() => []);
        evidence.set(speaker, rows);
      }
      rows[best]!.push(face.m / (face.fm + normalizerEps));
    }
  }

  const candidates: Array<{ speaker: string; seat: number; margin: number; n: number }> = [];
  for (const [speaker, rows] of evidence) {
    const means = rows.map((r) =>
      r.length > 0 ? r.reduce((s, v) => s + v, 0) / r.length : 0,
    );
    const order = means
      .map((mean, seat) => ({ mean, seat }))
      .sort((a, b) => b.mean - a.mean);
    const bestRow = rows[order[0]!.seat]!;
    if (bestRow.length < minSamples) continue;
    if (order[0]!.mean < minActivity) continue;
    const second = order[1]?.mean ?? 0;
    const margin = order[0]!.mean / Math.max(second, 1e-6);
    if (margin < minMargin) continue;
    candidates.push({ speaker, seat: order[0]!.seat, margin, n: bestRow.length });
  }

  candidates.sort((a, b) => b.margin - a.margin);
  const takenSeats = new Set<number>();
  for (const c of candidates) {
    if (takenSeats.has(c.seat) || out.has(c.speaker)) continue;
    takenSeats.add(c.seat);
    out.set(c.speaker, c.seat);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Face tracks
// ---------------------------------------------------------------------------

function cropCenterY(
  faceCenterY: number,
  baseCropHFrac: number,
  zoom: number,
  options: FrameFaceOptions,
): number {
  const headroomFrac = options.headroomFrac ?? FACE_FRAME_HEADROOM_FRACTION;
  return Math.max(0, Math.min(1,
    faceCenterY + (0.5 - headroomFrac) * baseCropHFrac / zoom,
  ));
}

/**
 * Builds a bounded camera path for one observed seat. The shot's median face
 * size decides zoom once. Individual samples may only move the crop center.
 * Association starts at the shot seat but then follows the last accepted
 * face, so a genuine camera pan is not dropped once it travels beyond the
 * shot median. A size check and bounded per-sample travel still make a brief
 * unrelated detection safer to ignore than to follow.
 */
export function cropTrackForSeat(
  shot: Shot,
  samples: readonly MultiFaceSample[],
  seat: ShotSeat,
  baseCropHFrac: number,
  zoom: number,
  options: FrameFaceOptions = {},
): Array<{ timeSec: number; cxNorm: number; cyNorm: number }> {
  const candidates: Array<{ timeSec: number; cxNorm: number; cyNorm: number }> = [];
  let previous: { face: DetectedFace; timeSec: number } | null = null;
  for (const sample of samples) {
    if (sample.t < shot.startSec || sample.t >= shot.endSec) continue;
    const anchor: Pick<DetectedFace, "cx" | "cy" | "h"> = previous?.face ?? seat;
    const maxDistance = previous
      ? Math.min(0.32, 0.16 + (sample.t - previous.timeSec) * 0.5)
      : 0.36;
    const face: DetectedFace | undefined = [...sample.faces]
      .filter((candidate) => {
        const sizeRatio: number = candidate.h / Math.max(anchor.h, 1e-6);
        return sizeRatio >= 0.55 && sizeRatio <= 1.8;
      })
      .sort(
        (left, right) =>
          Math.hypot(left.cx - anchor.cx, left.cy - anchor.cy) -
          Math.hypot(right.cx - anchor.cx, right.cy - anchor.cy),
      )[0];
    if (!face || Math.hypot(face.cx - anchor.cx, face.cy - anchor.cy) > maxDistance) {
      continue;
    }
    previous = { face, timeSec: sample.t };
    candidates.push({
      timeSec: sample.t,
      cxNorm: face.cx,
      cyNorm: cropCenterY(face.cy, baseCropHFrac, zoom, options),
    });
  }
  if (candidates.length === 0) return [];

  const smoothed: typeof candidates = [];
  for (const candidate of candidates) {
    const previous = smoothed[smoothed.length - 1];
    if (!previous) {
      smoothed.push({ ...candidate });
      continue;
    }
    // Dead-zone avoids detector jitter. EMA gives deliberate movement when
    // the subject really moves, without inventing any new camera cuts.
    const dx = candidate.cxNorm - previous.cxNorm;
    const dy = candidate.cyNorm - previous.cyNorm;
    const distance = Math.hypot(dx, dy);
    // Smooth detector noise, but respond rapidly to a deliberate pan. At
    // this scale a fixed 0.35 EMA lags the crop outside a moving face.
    const follow = distance > 0.03 ? 0.8 : 0.35;
    smoothed.push({
      timeSec: candidate.timeSec,
      cxNorm: Math.abs(dx) < 0.014 ? previous.cxNorm : previous.cxNorm + dx * follow,
      cyNorm: Math.abs(dy) < 0.014 ? previous.cyNorm : previous.cyNorm + dy * follow,
    });
  }
  const bounded = smoothed.length <= 24
    ? smoothed
    : Array.from({ length: 24 }, (_, index) =>
      smoothed[Math.round(index * (smoothed.length - 1) / 23)]!,
    );
  const first = bounded[0]!;
  const last = bounded[bounded.length - 1]!;
  return [
    { ...first, timeSec: shot.startSec },
    ...bounded.filter((keyframe) => keyframe.timeSec > shot.startSec && keyframe.timeSec < shot.endSec),
    { ...last, timeSec: shot.endSec },
  ].filter((keyframe, index, list) => index === 0 || keyframe.timeSec > list[index - 1]!.timeSec);
}

/** Speech time per speaker within a window, from turns. */
export function speechShareInWindow(
  turns: SpeakerTurn[],
  startSec: number,
  endSec: number,
): Map<string, number> {
  const shares = new Map<string, number>();
  for (const turn of turns) {
    const s = Math.max(turn.startSec, startSec);
    const e = Math.min(turn.endSec, endSec);
    if (e <= s) continue;
    shares.set(turn.speaker, (shares.get(turn.speaker) ?? 0) + (e - s));
  }
  return shares;
}
