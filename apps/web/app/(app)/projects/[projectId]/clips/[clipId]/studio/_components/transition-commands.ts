import { type CompositionSeam, removeAllSeamTransitions, upsertSeamTransition } from "@narriflow/composition-plan";
import {
  PICTURE_EFFECT_LIMITS,
  type StudioTransitions,
  studioTransitionsEqual,
  TRANSITION_TYPES,
  type TransitionType,
} from "@narriflow/validators";

/**
 * The Transitions tool's edits as pure functions over the plan's seams (decisions.md D1, D5, D14). Each returns the
 * next `studioEdits.transitions`, or the same object when nothing would change, so a caller dispatches one undo step
 * per gesture and none for a no-op. Every seam write goes through `upsertSeamTransition`, which never re-keys a
 * stored record: the save gate keys on its exact `sourceMs`, so a record matched at 10010 for a seam at 10000 stays at
 * 10010.
 */

/** A tile in the grid: None, or one of the shipped types. Flip, Film burn and Glitch are deferred. */
export type TransitionChoice = TransitionType | "none";

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  "flash-black": "Flash black",
  "flash-white": "Flash white",
  "slide-left": "Slide left",
  "slide-right": "Slide right",
  "slide-up": "Slide up",
  "slide-down": "Slide down",
  "push-in": "Push in",
  stretch: "Stretch",
  wink: "Wink",
  blur: "Blur",
  light: "Light",
};

/** The grid's order, OpusClip's: None, then the flashes, the slides, and the rest. */
export const TRANSITION_GRID_ORDER: readonly TransitionChoice[] = ["none", ...TRANSITION_TYPES];

/** Why a seam cannot take a transition. `ineligible` is a side under `seamSideMinSec`. */
export type SeamRefusal = "ineligible" | "scene_block" | "broll";

export const SEAM_REFUSAL_COPY: Record<SeamRefusal, string> = {
  ineligible: "Needs 1 s of video on each side",
  scene_block: "Scene block here",
  broll: "Covered by B-roll",
};

/** Why `seam` cannot take a transition, or null when it can. A blocked seam says what blocks it first. */
export function seamRefusal(seam: Pick<CompositionSeam, "eligible" | "blockedBy">): SeamRefusal | null {
  if (seam.blockedBy) return seam.blockedBy;
  return seam.eligible ? null : "ineligible";
}

/**
 * The live seam a stored selection key names: the seam keyed exactly there, else the one whose stored record is keyed
 * there, else the nearest within the Seam Key tolerance. Null when the seam is gone.
 */
export function resolveSeam(seams: readonly CompositionSeam[], key: number | null): CompositionSeam | null {
  if (key === null) return null;
  const exact = seams.find((seam) => seam.sourceMs === key) ?? seams.find((seam) => seam.record?.sourceMs === key);
  if (exact) return exact;
  let nearest: CompositionSeam | null = null;
  let nearestDistance: number = PICTURE_EFFECT_LIMITS.seamKeyToleranceMs;
  for (const seam of seams) {
    const distance = Math.abs(seam.sourceMs - key);
    if (distance <= nearestDistance) {
      nearest = seam;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * The key a selection holds for `seam`: its matched record's `sourceMs` when it has one, else its own. The plan
 * matches a record within the Seam Key tolerance, so a boundary that later shifts keeps matching the record while it
 * could drift out of reach of the seam's own key. The stored record is never touched.
 */
export function seamSelectionKey(seam: Pick<CompositionSeam, "sourceMs" | "record">): number {
  return seam.record?.sourceMs ?? seam.sourceMs;
}

/**
 * The selection key after the plan changed: the key of the seam it still names (re-anchored to its record), or null
 * when that seam is gone.
 */
export function selectionAfterPlanChange(seams: readonly CompositionSeam[], key: number | null): number | null {
  const seam = resolveSeam(seams, key);
  return seam ? seamSelectionKey(seam) : null;
}

/** The seam a pick with nothing selected lands on: the nearest one that can take a transition, the earlier on a tie. */
export function nearestOpenSeam(seams: readonly CompositionSeam[], playheadSec: number): CompositionSeam | null {
  let best: CompositionSeam | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const seam of seams) {
    if (seamRefusal(seam)) continue;
    const distance = Math.abs(seam.compositionSec - playheadSec);
    if (distance < bestDistance) {
      best = seam;
      bestDistance = distance;
    }
  }
  return best;
}

/** What the seam shows now: its stored record, else the auto-filled transition, else none. */
export function seamChoice(seam: Pick<CompositionSeam, "record" | "transition">): TransitionChoice {
  return seam.record?.type ?? seam.transition?.type ?? "none";
}

/** The duration the seam runs with: the resolved window, else the stored one capped like the plan caps it. */
export function seamDurationSec(seam: Pick<CompositionSeam, "record" | "transition" | "maxDurationSec">): number {
  return (
    seam.transition?.durationSec ??
    Math.min(seam.record?.durationSec ?? PICTURE_EFFECT_LIMITS.transitionDefaultSec, seam.maxDurationSec)
  );
}

export const DURATION_STEP_SEC = 0.1;

/**
 * The duration slider's range for a seam: 0.2 s up to the smaller of 5 s and the seam's own cap, on 0.1 s steps (the
 * top rounds down onto a step, never under the minimum).
 */
export function durationBounds(seam: Pick<CompositionSeam, "maxDurationSec">): { min: number; max: number } {
  const min = PICTURE_EFFECT_LIMITS.transitionMinSec;
  const cap = Math.min(PICTURE_EFFECT_LIMITS.transitionMaxSec, seam.maxDurationSec);
  const max = Math.floor(cap / DURATION_STEP_SEC + 1e-9) * DURATION_STEP_SEC;
  return { min, max: Math.max(min, Math.round(max * 10) / 10) };
}

/** The slider's value: the effective duration, held inside the bounds. */
export function sliderValue(seam: Pick<CompositionSeam, "record" | "transition" | "maxDurationSec">): number {
  const { min, max } = durationBounds(seam);
  return Math.round(Math.min(max, Math.max(min, seamDurationSec(seam))) * 10) / 10;
}

export const formatSeconds = (sec: number): string => `${sec.toFixed(1)}s`;

export type TransitionEdit =
  | { readonly ok: true; readonly transitions: StudioTransitions; readonly seam: CompositionSeam }
  | { readonly ok: false; readonly reason: "no-seam" | "no-effect" | "limit" | SeamRefusal };

const settled = (before: StudioTransitions, after: StudioTransitions): StudioTransitions =>
  studioTransitionsEqual(before, after) ? before : after;

/**
 * A tile click. It applies to the selected seam; with none selected it takes the nearest seam that can carry one to the
 * playhead, and the result's `seam` is what the Studio then selects.
 *
 * None always works, whatever the seam's state (a record can outlive its seam's eligibility, and a downgraded plan
 * must be able to remove it): with Auto transitions on it writes a `none` record, whether or not Auto fills the seam
 * now, so a later change cannot refill it; with Auto off it removes the record. Only an effect is refused on a seam
 * that can't take one.
 */
export function pickTransition(input: {
  transitions: StudioTransitions;
  seams: readonly CompositionSeam[];
  selectedKey: number | null;
  playheadSec: number;
  choice: TransitionChoice;
}): TransitionEdit {
  const { transitions, seams, choice } = input;
  const seam = resolveSeam(seams, input.selectedKey) ?? nearestOpenSeam(seams, input.playheadSec);
  if (!seam) return { ok: false, reason: "no-seam" };
  const refusal = seamRefusal(seam);
  if (refusal && choice !== "none") return { ok: false, reason: refusal };
  const durationSec = seam.record?.durationSec ?? PICTURE_EFFECT_LIMITS.transitionDefaultSec;
  let value: { type: TransitionChoice; durationSec: number } | null;
  if (choice !== "none") value = { type: choice, durationSec };
  else value = transitions.auto.enabled ? { type: "none", durationSec } : null;
  const result = upsertSeamTransition(transitions, seams, seam, value);
  if (!result.ok) return { ok: false, reason: "limit" };
  return { ok: true, transitions: settled(transitions, result.transitions), seam };
}

/** Delete or Backspace on a selected seam: None for that seam only (no nearest fallback). */
export function removeSelectedTransition(input: {
  transitions: StudioTransitions;
  seams: readonly CompositionSeam[];
  selectedKey: number | null;
}): TransitionEdit {
  const seam = resolveSeam(input.seams, input.selectedKey);
  if (!seam) return { ok: false, reason: "no-seam" };
  return pickTransition({ ...input, playheadSec: seam.compositionSec, choice: "none" });
}

/** The duration slider: resizes the selected seam's effect, keeping its type. A seam with no effect has nothing to size. */
export function setSeamDuration(input: {
  transitions: StudioTransitions;
  seams: readonly CompositionSeam[];
  selectedKey: number | null;
  durationSec: number;
}): TransitionEdit {
  const seam = resolveSeam(input.seams, input.selectedKey);
  if (!seam) return { ok: false, reason: "no-seam" };
  const refusal = seamRefusal(seam);
  if (refusal) return { ok: false, reason: refusal };
  const type = seamChoice(seam);
  if (type === "none") return { ok: false, reason: "no-effect" };
  const { min, max } = durationBounds(seam);
  const durationSec = Math.min(max, Math.max(min, input.durationSec));
  const result = upsertSeamTransition(input.transitions, input.seams, seam, { type, durationSec });
  if (!result.ok) return { ok: false, reason: "limit" };
  return { ok: true, transitions: settled(input.transitions, result.transitions), seam };
}

export type ApplyAllResult = {
  readonly transitions: StudioTransitions;
  /** Seams that now carry the style. */
  readonly applied: number;
  /** Seams left out because the stored list is full. */
  readonly leftOut: number;
};

/**
 * Apply to all: the style and duration on every seam that can take one, in time order. A seam already carrying exactly
 * that record is skipped. The list holds `PICTURE_EFFECT_LIMITS.seamTransitions` records, so it stops there and
 * reports how many seams it left out.
 */
export function applyToAllSeams(input: {
  transitions: StudioTransitions;
  seams: readonly CompositionSeam[];
  type: TransitionType;
  durationSec: number;
}): ApplyAllResult {
  const durationSec = Math.min(
    PICTURE_EFFECT_LIMITS.transitionMaxSec,
    Math.max(PICTURE_EFFECT_LIMITS.transitionMinSec, input.durationSec),
  );
  // The helper keeps a record only while a seam in the list references it, so each write updates its seam's record.
  const live: { sourceMs: number; record: CompositionSeam["record"] }[] = input.seams.map(({ sourceMs, record }) => ({
    sourceMs,
    record,
  }));
  let transitions = input.transitions;
  let applied = 0;
  let leftOut = 0;
  for (const [index, seam] of input.seams.entries()) {
    if (seamRefusal(seam)) continue;
    if (seam.record && seam.record.type === input.type && seam.record.durationSec === durationSec) {
      applied += 1;
      continue;
    }
    const result = upsertSeamTransition(transitions, live, seam, { type: input.type, durationSec });
    if (!result.ok) {
      leftOut += 1;
      continue;
    }
    transitions = result.transitions;
    // Pruning may have dropped records of seams that were not live, never one a seam references.
    live[index] = { sourceMs: seam.sourceMs, record: { sourceMs: seam.record?.sourceMs ?? seam.sourceMs, type: input.type, durationSec } };
    applied += 1;
  }
  return { transitions: settled(input.transitions, transitions), applied, leftOut };
}

/**
 * Remove all transitions: every stored record, dormant ones included, and Auto transitions off, since either one
 * gates export and a downgraded plan must be able to clear them. Always allowed.
 */
export function removeAllTransitions(transitions: StudioTransitions): StudioTransitions {
  const cleared = removeAllSeamTransitions(transitions);
  return settled(transitions, cleared.auto.enabled ? { ...cleared, auto: { ...cleared.auto, enabled: false } } : cleared);
}

export function setAutoTransitions(transitions: StudioTransitions, enabled: boolean): StudioTransitions {
  return settled(transitions, { ...transitions, auto: { ...transitions.auto, enabled } });
}

export function setAutoTransitionType(transitions: StudioTransitions, type: TransitionType): StudioTransitions {
  return settled(transitions, { ...transitions, auto: { ...transitions.auto, type } });
}
