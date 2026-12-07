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

/** The stored record matched to a seam (`StudioTransitions.seams[n]`), whatever its type. */
export interface CompositionSeamRecord {
  readonly sourceMs: number;
  readonly type: TransitionType | "none";
  readonly durationSec: number;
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
  /** Why the seam cannot carry a transition: a Scene Block is anchored within `sceneBlockBlockMs` of it, or B-roll covers it. */
  readonly blockedBy: CompositionSeamBlock | null;
  /**
   * The longest window the seam takes: `maxSeamDurationSec`, and twice the edited distance to the nearest Scene Block
   * anchor, so the centred window never crosses an inserted Scene Block.
   */
  readonly maxDurationSec: number;
  /**
   * The stored record matched to this seam, null when none. It is set whatever the seam's eligibility, and `none`
   * records are included. Edit it through `upsertSeamTransition`, which never re-keys it.
   */
  readonly record: CompositionSeamRecord | null;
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

/** A seam this close to a Scene Block anchor (either side) is blocked: the block's entrance and exit sit on it. */
export const SCENE_BLOCK_BLOCK_MS = 100;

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
    // Edited time is base edited time on both sides: `sceneBlockAnchorsSec` is already before inserted Scene Blocks.
    const anchorDistanceSec = input.sceneBlockAnchorsSec.reduce(
      (nearest, anchor) => Math.min(nearest, Math.abs(anchor - seam.editedSec)),
      Number.POSITIVE_INFINITY,
    );
    const blockedBy: CompositionSeamBlock | null =
      anchorDistanceSec <= SCENE_BLOCK_BLOCK_MS / 1000 + EPSILON_SEC
      ? "scene_block"
      : input.brollRanges.some(
            // Covers means the seam is inside the B-roll; B-roll that starts or ends at the seam leaves a
            // footage cut there, and the transition runs on the picture B-roll is part of (D4).
            (range) => range.startSec + EPSILON_SEC < seam.editedSec && seam.editedSec < range.endSec - EPSILON_SEC,
          )
        ? "broll"
        : null;
    // Whole milliseconds, rounded down so the centred window never reaches past the anchor; the seam may sit off the
    // ms grid. The epsilon only absorbs float noise in an exact distance.
    const maxDurationSec = Math.min(
      maxSeamDurationSec(leftSec, rightSec),
      Math.floor(2 * anchorDistanceSec * 1000 + 1e-6) / 1000,
    );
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
      record: record ? { sourceMs: record.sourceMs, type: record.type, durationSec: record.durationSec } : null,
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

export type SeamTransitionValue = { readonly type: TransitionType | "none"; readonly durationSec: number };

/**
 * `upsertSeamTransition`'s outcome: the new transitions, or `{ ok: false, reason: "limit" }` when the seam needs a
 * new record, `PICTURE_EFFECT_LIMITS.seamTransitions` are stored and none is dormant to prune.
 */
export type UpsertSeamTransitionResult =
  | { readonly ok: true; readonly transitions: StudioTransitions }
  | { readonly ok: false; readonly reason: "limit" };

/**
 * The one way a seam's transition is edited (decisions.md D14.3). `value` null removes the seam's record.
 *
 * - A seam with a matched record (`seam.record`) updates that record in place and keeps its `sourceMs`: the save gate
 *   keys on exact `sourceMs`, so re-keying a record that matched within the tolerance would read as remove + add.
 * - Otherwise a record keyed `seam.sourceMs` is inserted in sorted order.
 * - A full list prunes every dormant record (one no `seams[n].record` references) before inserting.
 *
 * Pure; the input is untouched. The result passes `studioTransitionsSchema` (the duration is clamped into its range).
 */
export function upsertSeamTransition(
  transitions: StudioTransitions,
  seams: readonly Pick<CompositionSeam, "sourceMs" | "record">[],
  seam: Pick<CompositionSeam, "sourceMs" | "record">,
  value: SeamTransitionValue | null,
): UpsertSeamTransitionResult {
  // A record already stored at the seam's own key is its record, even when matching gave it to nobody.
  const keyed = seam.record?.sourceMs ?? seam.sourceMs;
  const existing = transitions.seams.some((record) => record.sourceMs === keyed);
  if (value === null) {
    if (!existing) return { ok: true, transitions };
    return { ok: true, transitions: { ...transitions, seams: transitions.seams.filter((record) => record.sourceMs !== keyed) } };
  }
  const next = {
    type: value.type,
    durationSec: Math.min(
      PICTURE_EFFECT_LIMITS.transitionMaxSec,
      Math.max(PICTURE_EFFECT_LIMITS.transitionMinSec, value.durationSec),
    ),
  };
  if (existing) {
    return {
      ok: true,
      transitions: {
        ...transitions,
        seams: transitions.seams.map((record) => (record.sourceMs === keyed ? { sourceMs: keyed, ...next } : record)),
      },
    };
  }
  let records = transitions.seams;
  if (records.length >= PICTURE_EFFECT_LIMITS.seamTransitions) {
    const live = new Set(seams.flatMap((entry) => (entry.record ? [entry.record.sourceMs] : [])));
    records = records.filter((record) => live.has(record.sourceMs));
    if (records.length >= PICTURE_EFFECT_LIMITS.seamTransitions) return { ok: false, reason: "limit" };
  }
  const at = records.findIndex((record) => record.sourceMs > seam.sourceMs);
  const inserted = { sourceMs: seam.sourceMs, ...next };
  return {
    ok: true,
    transitions: {
      ...transitions,
      seams: at === -1 ? [...records, inserted] : [...records.slice(0, at), inserted, ...records.slice(at)],
    },
  };
}

/**
 * Clears every stored record, dormant ones included (they gate export, so the Studio offers this as "Remove all
 * transitions"), and leaves `auto` alone.
 */
export function removeAllSeamTransitions(transitions: StudioTransitions): StudioTransitions {
  return { ...transitions, seams: [] };
}
