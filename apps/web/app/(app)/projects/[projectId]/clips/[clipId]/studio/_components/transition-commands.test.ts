import { describe, expect, test } from "bun:test";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { defaultStudioTransitions, PICTURE_EFFECT_LIMITS, type StudioTransitions, studioTransitionsSchema } from "@narriflow/validators";
import {
  applyToAllSeams,
  durationBounds,
  nearestOpenSeam,
  pickTransition,
  removeAllTransitions,
  removeSelectedTransition,
  resolveSeam,
  seamChoice,
  seamSelectionKey,
  selectionAfterPlanChange,
  seamRefusal,
  setAutoTransitions,
  setAutoTransitionType,
  setSeamDuration,
  sliderValue,
  TRANSITION_GRID_ORDER,
} from "./transition-commands";

/** A seam at `sec` (composition seconds and ms), with open sides unless told otherwise. */
function seam(sec: number, extra: Partial<CompositionSeam> = {}): CompositionSeam {
  return {
    sourceMs: sec * 1000,
    editedSec: sec,
    compositionSec: sec,
    kind: "cut",
    leftSec: 10,
    rightSec: 10,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 5,
    record: null,
    transition: null,
    ...extra,
  };
}

const withRecord = (s: CompositionSeam, type: StudioTransitions["seams"][number]["type"], durationSec = 0.5, key = s.sourceMs): CompositionSeam => ({
  ...s,
  record: { sourceMs: key, type, durationSec },
  transition: type === "none" ? null : { type, durationSec, source: "manual" },
});

const on = (type: "flash-black" = "flash-black"): StudioTransitions => ({ auto: { enabled: true, type }, seams: [] });
const stored = (seams: StudioTransitions["seams"], auto = defaultStudioTransitions().auto): StudioTransitions => ({ auto, seams });

describe("the grid", () => {
  test("is None plus the eleven shipped types, without the deferred ones", () => {
    expect(TRANSITION_GRID_ORDER).toHaveLength(12);
    expect(TRANSITION_GRID_ORDER[0]).toBe("none");
    for (const deferred of ["flip", "film-burn", "glitch"]) expect(TRANSITION_GRID_ORDER).not.toContain(deferred as never);
  });
});

describe("picking a tile", () => {
  const seams = [seam(10), seam(20), seam(30)];

  test("applies to the selected seam at the default duration", () => {
    const result = pickTransition({ transitions: defaultStudioTransitions(), seams, selectedKey: 20_000, playheadSec: 0, choice: "slide-left" });
    expect(result.ok && result.transitions.seams).toEqual([{ sourceMs: 20_000, type: "slide-left", durationSec: 0.5 }]);
    expect(result.ok && result.seam.sourceMs).toBe(20_000);
  });

  test("with no selection takes the nearest open seam to the playhead and reports it for selection", () => {
    const result = pickTransition({ transitions: defaultStudioTransitions(), seams, selectedKey: null, playheadSec: 27, choice: "blur" });
    expect(result.ok && result.seam.sourceMs).toBe(30_000);
    expect(result.ok && result.transitions.seams.map((record) => record.sourceMs)).toEqual([30_000]);
  });

  test("the nearest seam skips blocked and ineligible ones", () => {
    const crowded = [seam(10), seam(19, { eligible: false }), seam(20, { blockedBy: "broll" }), seam(30)];
    expect(nearestOpenSeam(crowded, 20)?.sourceMs).toBe(10_000);
    expect(nearestOpenSeam(crowded, 24)?.sourceMs).toBe(30_000);
    expect(nearestOpenSeam([seam(5, { eligible: false })], 5)).toBeNull();
  });

  test("keeps the record's own duration when the effect changes", () => {
    const target = withRecord(seam(10), "flash-white", 1.2);
    const result = pickTransition({ transitions: stored([{ sourceMs: 10_000, type: "flash-white", durationSec: 1.2 }]), seams: [target], selectedKey: 10_000, playheadSec: 0, choice: "wink" });
    expect(result.ok && result.transitions.seams).toEqual([{ sourceMs: 10_000, type: "wink", durationSec: 1.2 }]);
  });

  test("a blocked or ineligible selected seam refuses with its reason and changes nothing", () => {
    const refused = (blocked: Partial<CompositionSeam>) =>
      pickTransition({ transitions: defaultStudioTransitions(), seams: [seam(10, blocked)], selectedKey: 10_000, playheadSec: 0, choice: "blur" });
    expect(refused({ blockedBy: "broll" })).toEqual({ ok: false, reason: "broll" });
    expect(refused({ blockedBy: "scene_block" })).toEqual({ ok: false, reason: "scene_block" });
    expect(refused({ eligible: false })).toEqual({ ok: false, reason: "ineligible" });
    expect(seamRefusal(seam(1, { eligible: false, blockedBy: "broll" }))).toBe("broll");
  });

  test("no seam at all is a refusal", () => {
    expect(pickTransition({ transitions: defaultStudioTransitions(), seams: [], selectedKey: null, playheadSec: 0, choice: "blur" })).toEqual({ ok: false, reason: "no-seam" });
  });

  test("picking what the seam already has changes nothing (the same object comes back)", () => {
    const transitions = stored([{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }]);
    const result = pickTransition({ transitions, seams: [withRecord(seam(10), "blur")], selectedKey: 10_000, playheadSec: 0, choice: "blur" });
    expect(result.ok && result.transitions).toBe(transitions);
  });
});

describe("None", () => {
  const filled = withRecord(seam(10), "blur");
  const transitions = stored([{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }]);

  test("with Auto transitions off removes the record", () => {
    const result = pickTransition({ transitions, seams: [filled], selectedKey: 10_000, playheadSec: 0, choice: "none" });
    expect(result.ok && result.transitions.seams).toEqual([]);
  });

  test("with Auto transitions on writes a none record so Auto does not refill the seam", () => {
    const result = pickTransition({ transitions: { ...transitions, auto: { enabled: true, type: "flash-black" } }, seams: [filled], selectedKey: 10_000, playheadSec: 0, choice: "none" });
    expect(result.ok && result.transitions.seams).toEqual([{ sourceMs: 10_000, type: "none", durationSec: 0.5 }]);
  });

  test("with Auto on, None writes a none record on an Auto-filled seam and on one Auto does not fill yet", () => {
    const autoFilled = seam(10, { transition: { type: "flash-black", durationSec: 0.5, source: "auto" } });
    const filledResult = pickTransition({ transitions: on(), seams: [autoFilled], selectedKey: 10_000, playheadSec: 0, choice: "none" });
    expect(filledResult.ok && filledResult.transitions.seams).toEqual([{ sourceMs: 10_000, type: "none", durationSec: 0.5 }]);
    // 3 s on each side: Auto does not apply today, but would once a side reaches 5 s. The opt-out must persist.
    const shortSides = seam(10, { leftSec: 3, rightSec: 3 });
    const emptyResult = pickTransition({ transitions: on(), seams: [shortSides], selectedKey: 10_000, playheadSec: 0, choice: "none" });
    expect(emptyResult.ok && emptyResult.transitions.seams).toEqual([{ sourceMs: 10_000, type: "none", durationSec: 0.5 }]);
  });

  test("with Auto off, None on an empty seam changes nothing", () => {
    const start = defaultStudioTransitions();
    const result = pickTransition({ transitions: start, seams: [seam(10)], selectedKey: 10_000, playheadSec: 0, choice: "none" });
    expect(result.ok && result.transitions).toBe(start);
  });

  test("None and Delete remove a record from a seam that became blocked or ineligible (a downgraded plan needs this)", () => {
    const record = { sourceMs: 10_000, type: "blur" as const, durationSec: 0.5 };
    const transitions = stored([record]);
    for (const state of [{ blockedBy: "broll" }, { blockedBy: "scene_block" }, { eligible: false }, { eligible: false, blockedBy: "broll" }] as const) {
      const stuck = withRecord(seam(10, state), "blur");
      stuck.transition = null;
      const none = pickTransition({ transitions, seams: [stuck], selectedKey: 10_000, playheadSec: 0, choice: "none" });
      expect(none.ok && none.transitions.seams).toEqual([]);
      const deleted = removeSelectedTransition({ transitions, seams: [stuck], selectedKey: 10_000 });
      expect(deleted.ok && deleted.transitions.seams).toEqual([]);
      // With Auto on the opt-out is written instead, so Auto cannot refill the seam when it opens again.
      const autoOn = pickTransition({ transitions: { ...transitions, auto: { enabled: true, type: "flash-black" } }, seams: [stuck], selectedKey: 10_000, playheadSec: 0, choice: "none" });
      expect(autoOn.ok && autoOn.transitions.seams).toEqual([{ ...record, type: "none" }]);
      // An effect is still refused there.
      expect(pickTransition({ transitions, seams: [stuck], selectedKey: 10_000, playheadSec: 0, choice: "wink" }).ok).toBe(false);
    }
  });

  test("Delete on a selected seam is None for that seam only", () => {
    const result = removeSelectedTransition({ transitions, seams: [filled], selectedKey: 10_000 });
    expect(result.ok && result.transitions.seams).toEqual([]);
    expect(removeSelectedTransition({ transitions, seams: [filled], selectedKey: null })).toEqual({ ok: false, reason: "no-seam" });
  });
});

describe("never re-keys a record", () => {
  // The record matched within the 50 ms tolerance: it is keyed 10010 for a seam at 10000.
  const drifted = withRecord(seam(10), "flash-black", 0.5, 10_010);
  const transitions = stored([{ sourceMs: 10_010, type: "flash-black", durationSec: 0.5 }]);

  test("a pick, a resize and None keep the record at 10010", () => {
    const picked = pickTransition({ transitions, seams: [drifted], selectedKey: 10_000, playheadSec: 0, choice: "wink" });
    expect(picked.ok && picked.transitions.seams).toEqual([{ sourceMs: 10_010, type: "wink", durationSec: 0.5 }]);
    const resized = setSeamDuration({ transitions, seams: [drifted], selectedKey: 10_000, durationSec: 0.8 });
    expect(resized.ok && resized.transitions.seams).toEqual([{ sourceMs: 10_010, type: "flash-black", durationSec: 0.8 }]);
    const removed = removeSelectedTransition({ transitions, seams: [drifted], selectedKey: 10_000 });
    expect(removed.ok && removed.transitions.seams).toEqual([]);
  });

  test("Apply to all rewrites it in place", () => {
    const result = applyToAllSeams({ transitions, seams: [drifted, seam(30)], type: "blur", durationSec: 0.5 });
    expect(result.transitions.seams.map((record) => record.sourceMs)).toEqual([10_010, 30_000]);
  });

  test("a seam with a record is selected by the record's key, one without by its own", () => {
    expect(seamSelectionKey(drifted)).toBe(10_010);
    expect(seamSelectionKey(seam(10))).toBe(10_000);
  });

  test("a boundary shift within the record's tolerance keeps the selection (a live plan change)", () => {
    // Selected at 10000 with the record matched at 10040; a later boundary shift moves the seam to 10080.
    const matched = (seamMs: number) => ({ ...seam(seamMs / 1000), sourceMs: seamMs, record: { sourceMs: 10_040, type: "blur" as const, durationSec: 0.5 } });
    const before = [matched(10_000)];
    const key = selectionAfterPlanChange(before, seamSelectionKey(before[0]!));
    expect(key).toBe(10_040);
    const after = [matched(10_080)];
    expect(selectionAfterPlanChange(after, key)).toBe(10_040);
    // The old behaviour: the original key alone is 80 ms from the shifted seam and the selection was lost.
    expect(resolveSeam(after, 10_000)).toBeNull();
  });

  test("a selection made before the record existed is re-anchored to it once it matches", () => {
    const withMatch = [{ ...seam(10), record: { sourceMs: 10_040, type: "blur" as const, durationSec: 0.5 } }];
    expect(selectionAfterPlanChange(withMatch, 10_000)).toBe(10_040);
    // Removing the record anchors it to the seam again, and a vanished seam clears it.
    expect(selectionAfterPlanChange([seam(10)], 10_040)).toBe(10_000);
    expect(selectionAfterPlanChange([seam(30)], 10_000)).toBeNull();
    expect(selectionAfterPlanChange([seam(10)], null)).toBeNull();
  });

  test("the selection key finds the seam by its own key, its record's key, or the tolerance", () => {
    expect(resolveSeam([drifted], 10_000)).toBe(drifted);
    expect(resolveSeam([drifted], 10_010)).toBe(drifted);
    expect(resolveSeam([drifted], 10_030)).toBe(drifted);
    expect(resolveSeam([drifted], 10_200)).toBeNull();
    expect(resolveSeam([drifted], null)).toBeNull();
  });
});

describe("the duration slider", () => {
  test("runs 0.2 s to the smaller of 5 s and the seam's cap, on 0.1 s steps", () => {
    expect(durationBounds({ maxDurationSec: 5 })).toEqual({ min: 0.2, max: 5 });
    expect(durationBounds({ maxDurationSec: 12 })).toEqual({ min: 0.2, max: 5 });
    expect(durationBounds({ maxDurationSec: 0.977 })).toEqual({ min: 0.2, max: 0.9 });
    expect(durationBounds({ maxDurationSec: 0.2 })).toEqual({ min: 0.2, max: 0.2 });
  });

  test("shows the effective duration even when the stored one is longer, and writes what the user picks", () => {
    const capped = withRecord(seam(10, { maxDurationSec: 0.9 }), "blur", 3);
    capped.transition = { type: "blur", durationSec: 0.9, source: "manual" };
    expect(sliderValue(capped)).toBe(0.9);
    const result = setSeamDuration({ transitions: stored([{ sourceMs: 10_000, type: "blur", durationSec: 3 }]), seams: [capped], selectedKey: 10_000, durationSec: 0.6 });
    expect(result.ok && result.transitions.seams[0]?.durationSec).toBe(0.6);
  });

  test("clamps a write into the bounds", () => {
    const target = withRecord(seam(10, { maxDurationSec: 1 }), "blur");
    const high = setSeamDuration({ transitions: stored([{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }]), seams: [target], selectedKey: 10_000, durationSec: 4 });
    expect(high.ok && high.transitions.seams[0]?.durationSec).toBe(1);
    const low = setSeamDuration({ transitions: stored([{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }]), seams: [target], selectedKey: 10_000, durationSec: 0.05 });
    expect(low.ok && low.transitions.seams[0]?.durationSec).toBe(0.2);
  });

  test("an Auto-filled seam becomes a stored record of the same type; a seam with no effect has nothing to resize", () => {
    const autoFilled = seam(10, { transition: { type: "light", durationSec: 0.5, source: "auto" } });
    const result = setSeamDuration({ transitions: on(), seams: [autoFilled], selectedKey: 10_000, durationSec: 0.7 });
    expect(result.ok && result.transitions.seams).toEqual([{ sourceMs: 10_000, type: "light", durationSec: 0.7 }]);
    expect(setSeamDuration({ transitions: on(), seams: [seam(10)], selectedKey: 10_000, durationSec: 0.7 })).toEqual({ ok: false, reason: "no-effect" });
    expect(seamChoice(autoFilled)).toBe("light");
  });
});

describe("Apply to all", () => {
  test("writes the style and duration to every open seam in time order, and skips the rest", () => {
    const seams = [seam(10), seam(20, { eligible: false }), seam(30, { blockedBy: "scene_block" }), seam(40)];
    const result = applyToAllSeams({ transitions: defaultStudioTransitions(), seams, type: "push-in", durationSec: 0.8 });
    expect(result.transitions.seams).toEqual([
      { sourceMs: 10_000, type: "push-in", durationSec: 0.8 },
      { sourceMs: 40_000, type: "push-in", durationSec: 0.8 },
    ]);
    expect(result).toMatchObject({ applied: 2, leftOut: 0 });
  });

  test("stops at the limit and counts the seams it left out, keeping the ones it wrote", () => {
    const limit = PICTURE_EFFECT_LIMITS.seamTransitions;
    const seams = Array.from({ length: limit + 5 }, (_, index) => seam(10 + index * 2));
    const result = applyToAllSeams({ transitions: defaultStudioTransitions(), seams, type: "blur", durationSec: 0.5 });
    expect(result.transitions.seams).toHaveLength(limit);
    expect(result).toMatchObject({ applied: limit, leftOut: 5 });
    expect(studioTransitionsSchema.safeParse(result.transitions).success).toBe(true);
  });

  test("a full list prunes dormant records first and never the ones it just wrote", () => {
    const limit = PICTURE_EFFECT_LIMITS.seamTransitions;
    const dormant = Array.from({ length: limit }, (_, index) => ({ sourceMs: 500_000 + index * 1000, type: "wink" as const, durationSec: 0.5 }));
    const seams = Array.from({ length: 3 }, (_, index) => seam(10 + index * 10));
    const result = applyToAllSeams({ transitions: stored(dormant), seams, type: "blur", durationSec: 0.5 });
    expect(result.transitions.seams.map((record) => record.sourceMs)).toEqual([10_000, 20_000, 30_000]);
    expect(result.leftOut).toBe(0);
  });

  test("nothing to write returns the same object", () => {
    const transitions = stored([{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }]);
    const result = applyToAllSeams({ transitions, seams: [withRecord(seam(10), "blur")], type: "blur", durationSec: 0.5 });
    expect(result.transitions).toBe(transitions);
    expect(result.applied).toBe(1);
  });
});

describe("Remove all and Auto", () => {
  test("Remove all clears every record, dormant ones too, and turns Auto off (both gate export)", () => {
    const transitions: StudioTransitions = { auto: { enabled: true, type: "wink" }, seams: [{ sourceMs: 1000, type: "blur", durationSec: 0.5 }, { sourceMs: 2000, type: "none", durationSec: 0.5 }] };
    expect(removeAllTransitions(transitions)).toEqual({ auto: { enabled: false, type: "wink" }, seams: [] });
    const empty = defaultStudioTransitions();
    expect(removeAllTransitions(empty)).toBe(empty);
  });

  test("the Auto toggle and style are single writes that keep the other field", () => {
    const start = defaultStudioTransitions();
    expect(setAutoTransitions(start, true).auto).toEqual({ enabled: true, type: "flash-black" });
    expect(setAutoTransitionType(setAutoTransitions(start, true), "light").auto).toEqual({ enabled: true, type: "light" });
    expect(setAutoTransitions(start, false)).toBe(start);
  });
});
