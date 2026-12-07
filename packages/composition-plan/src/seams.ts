import {
  PICTURE_EFFECT_LIMITS,
  type EditedSegment,
  type StudioTransitions,
  type TransitionType,
} from "@narriflow/validators";

/**
 * Seams: the instants of the edited timeline where the picture changes by a
 * cut. A seam is a Layout Scene boundary or an edit cut (a join where removed
 * source sits between two kept source ranges: a transcript deletion, a Clip
 * Cleanup cut, a manual cut). Points within `seamKeyToleranceMs` of each other
 * are one seam. A seam is keyed by `sourceMs`, the source time of the first
 * kept frame after it, so a trim or a cut elsewhere never moves its key.
 *
 * Pure. `planClipComposition` derives the seams once per plan (they are
 * clip-wide, not per target) and resolves each seam's transition from the
 * stored records and the Auto rule (decisions.md D1, D3, D5).
 */

export type CompositionSeamKind = "layout" | "cut" | "both";
export type CompositionSeamBlock = "scene_block" | "broll";

export interface CompositionSeamTransition {
  readonly type: TransitionType;
  /** Effective seconds: the stored (or auto) duration capped at the seam's `maxDurationSec`. */
  readonly durationSec: number;
  readonly source: "manual" | "auto";
}

export interface CompositionSeam {
  /** The Seam Key: integer source ms of the first kept frame after the seam. */
  readonly sourceMs: number;
  /** Base edited seconds (before inserted Scene Blocks). */
  readonly editedSec: number;
  /** The composition clock, after inserted Scene Blocks shift time. */
  readonly compositionSec: number;
  readonly kind: CompositionSeamKind;
  /** The edited span back to the previous seam (or the clip start), and on to the next seam (or the clip end). */
  readonly leftSec: number;
  readonly rightSec: number;
  /** Both sides last at least `seamSideMinSec`. */
  readonly eligible: boolean;
  /** Why the seam cannot carry a transition: a Scene Block is anchored at it, or B-roll covers it. */
  readonly blockedBy: CompositionSeamBlock | null;
  /** The longest window the seam takes; see `maxSeamDurationSec`. */
  readonly maxDurationSec: number;
  /** The resolved transition, or null: none stored or auto-filled, `none`, ineligible or blocked. */
  readonly transition: CompositionSeamTransition | null;
}

/** An effective layout boundary (`ProjectedLayoutScene.startSec` and `.sourceStartSec`), not the first scene's. */
export interface LayoutSeamPoint {
  readonly editedSec: number;
  readonly sourceSec: number;
}

export interface PlanSeamsInput {
  /** The clip's kept source segments (`buildClipCutPlan(...).segments`). */
  readonly segments: readonly EditedSegment[];
  readonly editedDurationSec: number;
  /** Layout Scene boundaries after sliver absorption; empty without usable layout evidence. */
  readonly layoutBoundaries: readonly LayoutSeamPoint[];
  readonly transitions: StudioTransitions;
  /** Base edited seconds where a Scene Block is inserted. */
  readonly sceneBlockAnchorsSec: readonly number[];
  /** B-roll placements actually drawn, in base edited seconds. */
  readonly brollRanges: readonly { readonly startSec: number; readonly endSec: number }[];
  /** Base edited seconds to the composition clock. */
  readonly toCompositionSec: (editedSec: number) => number;
}

/** Slack for the second comparisons below, far under a frame. */
const EPSILON_SEC = 1e-6;

const toMs = (sec: number): number => Math.round(Math.round(sec * 1e6) / 1e3);

interface SeamPoint {
  readonly editedSec: number;
  readonly sourceMs: number;
  readonly kind: "layout" | "cut";
}

/**
 * The longest window a seam takes, in seconds: half the shorter adjacent side
 * (decisions.md D3), never more than `transitionMaxSec`. The window is centred,
 * so it reaches a quarter of the shorter side into it. Lengthening that side
 * restores the stored duration.
 */
export function maxSeamDurationSec(leftSec: number, rightSec: number): number {
  return Math.max(0, Math.min(PICTURE_EFFECT_LIMITS.transitionMaxSec, Math.min(leftSec, rightSec) / 2));
}

/** Every live seam of the edited timeline, in time order, with its resolved transition. */
export function planSeams(input: PlanSeamsInput): CompositionSeam[] {
  const tolerance = PICTURE_EFFECT_LIMITS.seamKeyToleranceMs / 1000;
  const points: SeamPoint[] = [];
  for (const [index, segment] of input.segments.entries()) {
    const previous = input.segments[index - 1];
    if (previous && segment.sourceStartSec - previous.sourceEndSec > EPSILON_SEC) {
      points.push({ editedSec: segment.editedStartSec, sourceMs: toMs(segment.sourceStartSec), kind: "cut" });
    }
  }
  for (const boundary of input.layoutBoundaries) {
    points.push({ editedSec: boundary.editedSec, sourceMs: toMs(boundary.sourceSec), kind: "layout" });
  }
  points.sort((a, b) => a.editedSec - b.editedSec || (a.kind === b.kind ? 0 : a.kind === "cut" ? -1 : 1));

  // Points within the tolerance of the group's first point are one seam. A cut is the hard picture change, so it
  // names the seam when a layout boundary lands beside it.
  const merged: { editedSec: number; sourceMs: number; kind: CompositionSeamKind }[] = [];
  let group: SeamPoint[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const named = group.find((point) => point.kind === "cut") ?? group[0]!;
    const kinds = new Set(group.map((point) => point.kind));
    merged.push({
      editedSec: named.editedSec,
      sourceMs: named.sourceMs,
      kind: kinds.size === 2 ? "both" : named.kind,
    });
    group = [];
  };
  for (const point of points) {
    if (group.length > 0 && point.editedSec - group[0]!.editedSec > tolerance + EPSILON_SEC) flush();
    group.push(point);
  }
  flush();

  const records = matchRecords(merged, input.transitions.seams);
  const { auto } = input.transitions;
  return merged.map((seam, index): CompositionSeam => {
    const leftSec = seam.editedSec - (merged[index - 1]?.editedSec ?? 0);
    const rightSec = (merged[index + 1]?.editedSec ?? input.editedDurationSec) - seam.editedSec;
    const eligible =
      leftSec >= PICTURE_EFFECT_LIMITS.seamSideMinSec - EPSILON_SEC &&
      rightSec >= PICTURE_EFFECT_LIMITS.seamSideMinSec - EPSILON_SEC;
    const blockedBy: CompositionSeamBlock | null = input.sceneBlockAnchorsSec.some(
      (anchor) => Math.abs(anchor - seam.editedSec) <= tolerance + EPSILON_SEC,
    )
      ? "scene_block"
      : input.brollRanges.some(
            // Covers means the seam is inside the B-roll; B-roll that starts or ends at the seam leaves a
            // footage cut there, and the transition runs on the picture B-roll is part of (D4).
            (range) => range.startSec + EPSILON_SEC < seam.editedSec && seam.editedSec < range.endSec - EPSILON_SEC,
          )
        ? "broll"
        : null;
    const maxDurationSec = maxSeamDurationSec(leftSec, rightSec);
    const record = records.get(index);
    let transition: CompositionSeamTransition | null = null;
    if (eligible && blockedBy === null) {
      if (record) {
        if (record.type !== "none") {
          transition = {
            type: record.type,
            durationSec: Math.min(record.durationSec, maxDurationSec),
            source: "manual",
          };
        }
      } else if (
        auto.enabled &&
        Math.min(leftSec, rightSec) >= PICTURE_EFFECT_LIMITS.seamSideMinSec - EPSILON_SEC &&
        Math.max(leftSec, rightSec) >= PICTURE_EFFECT_LIMITS.autoLongSideMinSec - EPSILON_SEC
      ) {
        transition = {
          type: auto.type,
          durationSec: Math.min(PICTURE_EFFECT_LIMITS.transitionDefaultSec, maxDurationSec),
          source: "auto",
        };
      }
    }
    return {
      sourceMs: seam.sourceMs,
      editedSec: seam.editedSec,
      compositionSec: input.toCompositionSec(seam.editedSec),
      kind: seam.kind,
      leftSec,
      rightSec,
      eligible,
      blockedBy,
      maxDurationSec,
      transition,
    };
  });
}

/**
 * Attaches each stored record to the nearest live seam within the Seam Key
 * tolerance, one record per seam: pairs are taken nearest first, so when two
 * records compete for a seam the nearer wins. An unmatched record is dormant.
 * Returns the record by seam index.
 */
function matchRecords(
  seams: readonly { readonly sourceMs: number }[],
  records: StudioTransitions["seams"],
): Map<number, StudioTransitions["seams"][number]> {
  const pairs: { seam: number; record: number; distance: number }[] = [];
  records.forEach((record, recordIndex) => {
    seams.forEach((seam, seamIndex) => {
      const distance = Math.abs(seam.sourceMs - record.sourceMs);
      if (distance <= PICTURE_EFFECT_LIMITS.seamKeyToleranceMs) pairs.push({ seam: seamIndex, record: recordIndex, distance });
    });
  });
  pairs.sort((a, b) => a.distance - b.distance || a.seam - b.seam || a.record - b.record);
  const bySeam = new Map<number, StudioTransitions["seams"][number]>();
  const usedRecords = new Set<number>();
  for (const pair of pairs) {
    if (bySeam.has(pair.seam) || usedRecords.has(pair.record)) continue;
    bySeam.set(pair.seam, records[pair.record]!);
    usedRecords.add(pair.record);
  }
  return bySeam;
}
