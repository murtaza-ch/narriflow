import type {
  ClipLayoutEvidence,
  EditedSegment,
  LayoutEvidenceScene,
  LayoutEvidenceTrackKey,
} from "@narriflow/validators";
import { LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC } from "@narriflow/validators";

/**
 * Layout evidence is measured once over the preview proxy's padded source
 * window, in source seconds. This module projects it through a clip's cut
 * plan onto the edited timeline, so a trim, a word cut, Remove silences or
 * filler removal never retires it (fable-advice-evidence-v2.md §A).
 *
 * Pure and frame precise: a scene bound inside kept footage maps by
 * `editedStart + (source - sourceStart)`, never through the millisecond
 * rounding of `sourceToEdited`.
 */

/** A scene a trim or cut leaves shorter than this joins its neighbour. */
export const LAYOUT_SLIVER_SEC = 0.25;
/**
 * A tracked subject that moves further than this (a share of the frame) between the footage either side of a cut
 * join changed position at that cut: the scene is sliced there so the crop does not glide across it.
 */
export const LAYOUT_TRACK_JUMP = 0.02;
/** The FFmpeg adapter rejects a crop track longer than this. */
export const LAYOUT_SLICE_MAX_TRACK_KEYS = 48;

/** Times closer than this are one instant. */
const INSTANT_EPSILON_SEC = 1e-6;

export interface ProjectedLayoutSlice {
  /** Edited seconds. Slices of one scene are contiguous and cover it. */
  readonly startSec: number;
  readonly endSec: number;
  /** Each tracked subject's face-centre keys in edited time, strictly increasing, first and last on the slice bounds. */
  readonly tracks: ReadonlyMap<string, readonly LayoutEvidenceTrackKey[]>;
}

export interface ProjectedLayoutScene {
  /** The evidence scene's index. Gap scenes follow the last: head, then tail. */
  readonly index: number;
  /** Edited seconds: the whole layout scene, the span a scene edit covers. */
  readonly startSec: number;
  readonly endSec: number;
  /**
   * The source time of the scene's first kept frame, after sliver absorption: the scene's effective start
   * boundary, which a seam between layout scenes is keyed on (never `scene.startSec`, which a cut or an
   * absorbed sliver can move). Seconds on a microsecond grid.
   */
  readonly sourceStartSec: number;
  /**
   * The whole source shot, for choosing and framing: bounds stay in source time and its subjects keep the whole
   * shot's medians, presence and speech share, so cutting words never flips a layout.
   */
  readonly scene: LayoutEvidenceScene;
  /** Footage the evidence never analysed: no subjects, so the selector ranks it as plain footage. */
  readonly gap: boolean;
  /** One slice unless a tracked subject jumps at a cut join inside the scene; slices share the scene's range. */
  readonly slices: readonly ProjectedLayoutSlice[];
}

export interface LayoutEvidenceProjection {
  /** Contiguous over `[0, editedDurationSec]`. */
  readonly scenes: readonly ProjectedLayoutScene[];
  readonly hasGap: boolean;
}

export interface ProjectLayoutEvidenceInput {
  readonly evidence: Pick<ClipLayoutEvidence, "rangeStartSec" | "rangeEndSec" | "scenes">;
  /** The clip's kept source segments (`buildClipCutPlan(...).segments`). */
  readonly segments: readonly EditedSegment[];
  readonly editedDurationSec: number;
  /** The clip's source window: where an uncovered head or tail begins. */
  readonly window: { readonly startSec: number; readonly endSec: number };
}

interface Item {
  startSec: number;
  endSec: number;
  /** Index into `evidence.scenes`, or -1 for a gap. */
  source: number;
  /** A trim or cut shortened it. Only these join a neighbour as slivers. */
  truncated: boolean;
}

export function projectLayoutEvidence(input: ProjectLayoutEvidenceInput): LayoutEvidenceProjection {
  const { evidence, segments, editedDurationSec } = input;
  const edited = (sourceSec: number): number => {
    for (const segment of segments) {
      if (sourceSec <= segment.sourceStartSec) return segment.editedStartSec;
      if (sourceSec < segment.sourceEndSec) {
        return Math.min(editedDurationSec, segment.editedStartSec + (sourceSec - segment.sourceStartSec));
      }
    }
    return editedDurationSec;
  };
  const startCovered = evidence.rangeStartSec <= input.window.startSec + LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC;
  const endCovered = evidence.rangeEndSec >= input.window.endSec - LAYOUT_EVIDENCE_WINDOW_EPSILON_SEC;

  // Boundary j is the edited time of evidence scene j's start; the last is the range end. The map is monotone, so a
  // scene's bounds are its neighbours' and scenes stay contiguous. A bound inside a cut collapses onto the join.
  const bounds = evidence.scenes.map((scene) => edited(scene.startSec));
  bounds.push(edited(evidence.rangeEndSec));
  if (startCovered) bounds[0] = 0;
  if (endCovered) bounds[bounds.length - 1] = editedDurationSec;
  for (let index = 1; index < bounds.length; index += 1) bounds[index] = Math.max(bounds[index]!, bounds[index - 1]!);

  let items: Item[] = [];
  const headEnd = bounds[0]!;
  if (headEnd > INSTANT_EPSILON_SEC) items.push({ startSec: 0, endSec: headEnd, source: -1, truncated: false });
  for (const [index, scene] of evidence.scenes.entries()) {
    const startSec = bounds[index]!;
    const endSec = bounds[index + 1]!;
    if (endSec - startSec <= INSTANT_EPSILON_SEC) continue; // fully cut
    items.push({
      startSec,
      endSec,
      source: index,
      truncated: endSec - startSec < scene.endSec - scene.startSec - INSTANT_EPSILON_SEC,
    });
  }
  const tailStart = bounds[bounds.length - 1]!;
  if (editedDurationSec - tailStart > INSTANT_EPSILON_SEC) {
    items.push({ startSec: tailStart, endSec: editedDurationSec, source: -1, truncated: false });
  }
  if (items.length === 0) items = [{ startSec: 0, endSec: editedDurationSec, source: -1, truncated: false }];
  items = absorbSlivers(items);

  const sourceAt = (editedSec: number): number => {
    let segment = segments[0];
    for (const candidate of segments) {
      if (candidate.editedStartSec > editedSec + INSTANT_EPSILON_SEC) break;
      segment = candidate;
    }
    if (!segment) return input.window.startSec;
    // A microsecond grid keeps the edited-to-source round trip from leaving float noise in a millisecond key.
    return Math.round((segment.sourceStartSec + Math.max(0, editedSec - segment.editedStartSec)) * 1e6) / 1e6;
  };

  const scenes = items.map((item): ProjectedLayoutScene => {
    if (item.source < 0) {
      const gapIndex = evidence.scenes.length + (item.startSec > 0 ? 1 : 0);
      return {
        index: gapIndex,
        startSec: item.startSec,
        endSec: item.endSec,
        sourceStartSec: sourceAt(item.startSec),
        gap: true,
        scene: { startSec: item.startSec, endSec: item.endSec, content: "camera", group: false, facecam: false, subjects: [] },
        slices: [{ startSec: item.startSec, endSec: item.endSec, tracks: new Map() }],
      };
    }
    const scene = evidence.scenes[item.source]!;
    return {
      index: item.source,
      startSec: item.startSec,
      endSec: item.endSec,
      sourceStartSec: sourceAt(item.startSec),
      gap: false,
      scene,
      slices: sliceScene(scene, item, segments),
    };
  });
  return { scenes, hasGap: scenes.some((scene) => scene.gap) };
}

/** The scene with each subject's track replaced by the slice's own, for framing tiles. */
export function layoutSceneForSlice(scene: LayoutEvidenceScene, slice: ProjectedLayoutSlice): LayoutEvidenceScene {
  return {
    ...scene,
    subjects: scene.subjects.map((subject) => ({ ...subject, track: [...(slice.tracks.get(subject.id) ?? [])] })),
  };
}

/**
 * Joins each scene shorter than the sliver length to a neighbour, preferring the longer real scene, when a trim or cut
 * shortened it or it sits at either end of the clip (a cut a few frames inside the clip's edge would flash a second
 * layout on its first or last frames).
 */
function absorbSlivers(input: readonly Item[]): Item[] {
  const items = input.map((item) => ({ ...item }));
  const realNeighbours = (index: number) =>
    [index - 1, index + 1].filter((candidate) => items[candidate] && items[candidate]!.source >= 0);
  const width = (index: number) => items[index]!.endSec - items[index]!.startSec;
  for (;;) {
    const index = items.findIndex(
      (item, position) =>
        item.source >= 0 &&
        (item.truncated || position === 0 || position === items.length - 1) &&
        width(position) < LAYOUT_SLIVER_SEC &&
        realNeighbours(position).length > 0,
    );
    if (index < 0) return items;
    const [first, second] = realNeighbours(index) as [number, number | undefined];
    const target = second === undefined || width(first) >= width(second) ? first : second;
    const absorbed = items[index]!;
    const kept = items[target]!;
    kept.startSec = Math.min(kept.startSec, absorbed.startSec);
    kept.endSec = Math.max(kept.endSec, absorbed.endSec);
    items.splice(index, 1);
  }
}

interface Piece {
  /** The kept source footage of the scene... */
  readonly sourceLo: number;
  readonly sourceHi: number;
  /** ...and where it plays on the edited timeline. */
  readonly startSec: number;
  readonly endSec: number;
}

interface Point {
  readonly timeSec: number;
  readonly cx: number;
  readonly cy: number;
}

/**
 * The scene's kept footage split into slices, each with its subjects' tracks in edited time. A slice boundary falls at
 * a cut join where a tracked subject jumps (`LAYOUT_TRACK_JUMP`); at a quiet join the two sides' keys merge into one.
 */
function sliceScene(
  scene: LayoutEvidenceScene,
  item: Item,
  segments: readonly EditedSegment[],
): ProjectedLayoutSlice[] {
  const whole = (tracks: ReadonlyMap<string, readonly LayoutEvidenceTrackKey[]> = new Map()): ProjectedLayoutSlice[] => [
    { startSec: item.startSec, endSec: item.endSec, tracks },
  ];
  const tracked = scene.subjects.filter((subject) => subject.track.length > 0);
  if (tracked.length === 0) return whole();

  const pieces: Piece[] = [];
  for (const segment of segments) {
    const sourceLo = Math.max(scene.startSec, segment.sourceStartSec);
    const sourceHi = Math.min(scene.endSec, segment.sourceEndSec);
    if (sourceHi - sourceLo <= 1e-9) continue;
    const startSec = Math.max(item.startSec, segment.editedStartSec + (sourceLo - segment.sourceStartSec));
    const endSec = Math.min(item.endSec, startSec + (sourceHi - sourceLo));
    if (endSec - startSec > 1e-9) pieces.push({ sourceLo, sourceHi, startSec, endSec });
  }
  if (pieces.length === 0) return whole();

  const jumps = (before: Piece, after: Piece) =>
    tracked.some((subject) => {
      const left = trackValueAt(subject.track, before.sourceHi);
      const right = trackValueAt(subject.track, after.sourceLo);
      return Math.max(Math.abs(left.cx - right.cx), Math.abs(left.cy - right.cy)) > LAYOUT_TRACK_JUMP;
    });
  const groups: Piece[][] = [[pieces[0]!]];
  for (const piece of pieces.slice(1)) {
    const current = groups[groups.length - 1]!;
    if (jumps(current[current.length - 1]!, piece)) groups.push([piece]);
    else current.push(piece);
  }

  return groups.map((group, index): ProjectedLayoutSlice => {
    const startSec = index === 0 ? item.startSec : group[0]!.startSec;
    const endSec = index === groups.length - 1 ? item.endSec : groups[index + 1]![0]!.startSec;
    const tracks = new Map<string, LayoutEvidenceTrackKey[]>();
    for (const subject of tracked) {
      const keys = sliceTrack(subject.track, group, startSec, endSec);
      if (keys.length >= 2) tracks.set(subject.id, keys);
    }
    return { startSec, endSec, tracks };
  });
}

function sliceTrack(
  track: readonly LayoutEvidenceTrackKey[],
  group: readonly Piece[],
  startSec: number,
  endSec: number,
): LayoutEvidenceTrackKey[] {
  const raw: Point[] = [];
  for (const piece of group) {
    const at = (sourceSec: number): Point => {
      const value = trackValueAt(track, sourceSec);
      return { timeSec: piece.startSec + (sourceSec - piece.sourceLo), cx: value.cx, cy: value.cy };
    };
    raw.push(at(piece.sourceLo));
    for (const key of track) {
      if (key.timeSec > piece.sourceLo && key.timeSec < piece.sourceHi) raw.push(at(key.timeSec));
    }
    raw.push({ ...at(piece.sourceHi), timeSec: piece.endSec });
  }
  // Both sides of a quiet join sit at one instant: one key, halfway.
  const merged: Point[] = [];
  for (const point of raw) {
    const last = merged[merged.length - 1];
    if (last && point.timeSec - last.timeSec < INSTANT_EPSILON_SEC) {
      merged[merged.length - 1] = { timeSec: last.timeSec, cx: (last.cx + point.cx) / 2, cy: (last.cy + point.cy) / 2 };
    } else merged.push(point);
  }
  // First and last key sit on the slice bounds; a merged scene's extension holds the nearest value flat.
  const first = merged[0]!;
  if (first.timeSec - startSec > INSTANT_EPSILON_SEC) merged.unshift({ ...first, timeSec: startSec });
  else merged[0] = { ...first, timeSec: startSec };
  const last = merged[merged.length - 1]!;
  if (endSec - last.timeSec > INSTANT_EPSILON_SEC) merged.push({ ...last, timeSec: endSec });
  else merged[merged.length - 1] = { ...last, timeSec: endSec };

  const increasing = merged.filter((point, index) => index === 0 || point.timeSec > merged[index - 1]!.timeSec);
  return evenlyKept(increasing, LAYOUT_SLICE_MAX_TRACK_KEYS);
}

/** Linear between keys, flat outside them. */
function trackValueAt(track: readonly LayoutEvidenceTrackKey[], timeSec: number): { cx: number; cy: number } {
  const first = track[0]!;
  if (timeSec <= first.timeSec) return first;
  const last = track[track.length - 1]!;
  if (timeSec >= last.timeSec) return last;
  const right = track.findIndex((key) => key.timeSec >= timeSec);
  const a = track[right - 1]!;
  const b = track[right]!;
  const fraction = (timeSec - a.timeSec) / (b.timeSec - a.timeSec);
  return { cx: a.cx + (b.cx - a.cx) * fraction, cy: a.cy + (b.cy - a.cy) * fraction };
}

/** At most `max` items, evenly spaced, always keeping the first and the last. */
function evenlyKept<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return Array.from({ length: max }, (_, index) => items[Math.round((index * (items.length - 1)) / (max - 1))]!);
}
