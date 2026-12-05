import { describe, expect, test } from "bun:test";
import {
  backgroundLookAt,
  DEFAULT_BACKGROUND_LOOK,
  defaultStudioBackground,
  type LayoutKind,
  SCENE_LAYOUT_EDITS_MAX,
  type StudioBackground,
  studioBackgroundSchema,
} from "@narriflow/validators";
import {
  applyLookToSameLayout,
  backgroundButtonStates,
  isEditableScene,
  isHttpUrl,
  resetSameLayout,
  sceneLook,
  setSceneLook,
} from "./background-menu-model";
import type { LayoutTrackScene } from "./layout-menu-model";

const scene = (id: string, startSec: number, endSec: number, kind: LayoutKind): LayoutTrackScene => ({
  id,
  startSec,
  endSec,
  layout: { kind, source: "ai", editId: null, range: { startSec, endSec } },
  editRange: { startSec, endSec },
});

// Two Fill scenes, a Split scene, an inserted scene, then a third Fill scene.
const A = scene("a", 0, 4, "fill");
const B = scene("b", 4, 8, "fill");
const C = scene("c", 8, 12, "split");
const INSERTED: LayoutTrackScene = { id: "ins", startSec: 12, endSec: 13, layout: null, editRange: null };
const D = scene("d", 13, 17, "fill");
const TRACK = [A, B, C, INSERTED, D];
const ASPECT = "9:16";

let counter = 0;
const newId = () => `id-${++counter}`;
const ok = <T,>(value: T | "limit" | null): T => {
  if (value === null || value === "limit") throw new Error(`expected an edit, got ${value}`);
  return value;
};
const lookOf = (background: StudioBackground, target: LayoutTrackScene) => sceneLook(background, ASPECT, target);
/** `setSceneLook` on `track`, with ids from the counter. */
const setLook = (background: StudioBackground, target: LayoutTrackScene | null, patch: Parameters<typeof setSceneLook>[4], track: readonly LayoutTrackScene[] = TRACK) =>
  setSceneLook(background, ASPECT, track, target, patch, newId);
const pink = { style: "color" as const, color: "#FF00AA", cornerPct: 12, paddingPct: 4 };

describe("a scene's look", () => {
  test("is the default with no record, and for a scene that cannot be edited", () => {
    expect(lookOf(defaultStudioBackground(), A)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(sceneLook(defaultStudioBackground(), ASPECT, INSERTED)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(sceneLook(defaultStudioBackground(), ASPECT, null)).toEqual(DEFAULT_BACKGROUND_LOOK);
  });

  test("setting a value on scene A leaves B, which has the same layout, and C unchanged", () => {
    const next = ok(setLook(defaultStudioBackground(), A, pink));
    expect(lookOf(next, A)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, ...pink });
    expect(lookOf(next, B)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(lookOf(next, C)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(next.scenes).toHaveLength(1);
    expect(next.scenes[0]).toMatchObject({ aspectRatio: ASPECT, startSec: 0, endSec: 4 });
  });

  test("a patch keeps the rest of the scene's look, and keeps its record's id through a drag", () => {
    const first = ok(setLook(defaultStudioBackground(), A, { cornerPct: 12 }));
    const second = ok(setLook(first, A, { paddingPct: 4 }));
    expect(lookOf(second, A)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, cornerPct: 12, paddingPct: 4 });
    expect(second.scenes.map((record) => record.id)).toEqual(first.scenes.map((record) => record.id));
  });

  test("the clip's image goes once no scene uses Image, and stays while one does", () => {
    const url = "https://example.com/back.webp";
    const imageOnA = { ...ok(setLook(defaultStudioBackground(), A, { style: "image" })), imageUrl: url };
    const both = ok(applyLookToSameLayout(imageOnA, ASPECT, TRACK, A, newId));
    expect(both.imageUrl).toBe(url);
    const aBlur = ok(setLook(both, A, { style: "blur" }));
    expect(aBlur.imageUrl).toBe(url);
    expect(ok(resetSameLayout(both, ASPECT, TRACK, A, newId))).toEqual({ imageUrl: null, scenes: [] });
    expect(ok(setLook(imageOnA, A, { style: "blur", paddingPct: 3 })).imageUrl).toBeNull();
  });

  test("a look back at the default drops its record, and the input is not mutated", () => {
    const start = ok(setLook(defaultStudioBackground(), A, { cornerPct: 5 }));
    const snapshot = structuredClone(start);
    const back = ok(setLook(start, A, { cornerPct: 0 }));
    expect(back.scenes).toEqual([]);
    expect(start).toEqual(snapshot);
  });

  test("changing nothing, an uneditable scene and no scene are no edit", () => {
    expect(setLook(defaultStudioBackground(), A, { cornerPct: 0 })).toBeNull();
    expect(setLook(defaultStudioBackground(), INSERTED, { cornerPct: 9 })).toBeNull();
    expect(setLook(defaultStudioBackground(), null, { cornerPct: 9 })).toBeNull();
  });

  test("another ratio's records are left alone, and a record covering no current scene drops out", () => {
    const wide = { ...DEFAULT_BACKGROUND_LOOK, ...pink, id: "wide", aspectRatio: "16:9" as const, startSec: 0, endSec: 4 };
    const stale = { ...DEFAULT_BACKGROUND_LOOK, paddingPct: 2, id: "stale", aspectRatio: ASPECT, startSec: 50, endSec: 60 };
    const next = ok(setLook({ imageUrl: null, scenes: [wide, stale] }, A, { cornerPct: 7 }));
    expect(next.scenes.find((record) => record.id === "wide")).toEqual(wide);
    expect(next.scenes.some((record) => record.id === "stale")).toBe(false);
    expect(next.scenes).toHaveLength(2);
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });

  test("results pass the clip schema", () => {
    const next = ok(setLook(defaultStudioBackground(), A, { style: "image", cornerPct: 50, paddingPct: 20, blur: 100 }));
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });

  test("reports the limit only when the minimal records would pass the most allowed", () => {
    // Neighbouring scenes alternate between two looks, so no two touching scenes merge.
    const many = Array.from({ length: SCENE_LAYOUT_EDITS_MAX + 1 }, (_, at) => scene(`m${at}`, at, at + 1, "fill"));
    const full = {
      imageUrl: null,
      scenes: many.slice(0, SCENE_LAYOUT_EDITS_MAX).map((target, at) => ({
        ...DEFAULT_BACKGROUND_LOOK,
        paddingPct: 1 + (at % 2),
        id: `r${at}`,
        aspectRatio: ASPECT as const,
        ...target.editRange!,
      })),
    };
    expect(setLook(full, many[SCENE_LAYOUT_EDITS_MAX]!, { paddingPct: 5 }, many)).toBe("limit");
    expect(ok(setLook(full, many[0]!, { cornerPct: 7 }, many)).scenes).toHaveLength(SCENE_LAYOUT_EDITS_MAX);
    // A change that alters nothing is no edit, never a limit.
    expect(setLook(full, many[SCENE_LAYOUT_EDITS_MAX]!, { paddingPct: 0 }, many)).toBeNull();
  });
});

describe("records are minimal runs", () => {
  // Two touching Fill scenes, then a Split scene.
  const RUN_TRACK = [A, B, C];

  test("two adjacent scenes given the same look by Apply are one record", () => {
    const withA = ok(setLook(defaultStudioBackground(), A, pink, RUN_TRACK));
    const next = ok(applyLookToSameLayout(withA, ASPECT, RUN_TRACK, A, newId));
    expect(next.scenes).toHaveLength(1);
    expect(next.scenes[0]).toMatchObject({ startSec: 0, endSec: 8, ...pink });
    expect(lookOf(next, A)).toEqual(lookOf(next, B));
  });

  test("editing one scene of a run splits it and keeps the other's look", () => {
    const withA = ok(setLook(defaultStudioBackground(), A, pink, RUN_TRACK));
    const run = ok(applyLookToSameLayout(withA, ASPECT, RUN_TRACK, A, newId));
    const edited = ok(setLook(run, B, { cornerPct: 40 }, RUN_TRACK));
    expect(edited.scenes.map((record) => [record.startSec, record.endSec, record.cornerPct])).toEqual([
      [0, 4, pink.cornerPct],
      [4, 8, 40],
    ]);
    expect(lookOf(edited, A)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, ...pink });
    // The first record keeps its id, so a slider drag keeps rewriting one record per scene.
    expect(edited.scenes[0]!.id).toBe(run.scenes[0]!.id);
  });

  test("scenes that do not touch stay separate records, and so do different looks", () => {
    const gap = [scene("a", 0, 2, "fill"), scene("b", 3, 5, "fill")];
    const withA = ok(setLook(defaultStudioBackground(), gap[0]!, pink, gap));
    expect(ok(applyLookToSameLayout(withA, ASPECT, gap, gap[0]!, newId)).scenes).toHaveLength(2);
  });

  test("a slider drag over a run keeps one record's id from step to step", () => {
    const run = ok(applyLookToSameLayout(ok(setLook(defaultStudioBackground(), A, pink, RUN_TRACK)), ASPECT, RUN_TRACK, A, newId));
    const first = ok(setLook(run, B, { cornerPct: 20 }, RUN_TRACK));
    const second = ok(setLook(first, B, { cornerPct: 25 }, RUN_TRACK));
    expect(second.scenes.map((record) => record.id)).toEqual(first.scenes.map((record) => record.id));
  });
});

describe("a record written before evidence arrived", () => {
  // One whole-clip scene took a pink look. Evidence then split the clip into Fill, Split and Fit.
  const whole = scene("whole", 0, 6, "fill");
  const FILL = scene("fill", 0, 2, "fill");
  const SPLIT = scene("split", 2, 4, "split");
  const FIT = scene("fit", 4, 6, "fit");
  const SPLIT_TRACK = [FILL, SPLIT, FIT];
  const pinkAll = () => ok(setLook(defaultStudioBackground(), whole, pink, [whole]));
  const PINK = { ...DEFAULT_BACKGROUND_LOOK, ...pink };

  test("the whole-clip record gives every new scene its look", () => {
    const background = pinkAll();
    for (const target of SPLIT_TRACK) expect(lookOf(background, target)).toEqual(PINK);
  });

  test("Corner on Fill leaves Split and Fit pink", () => {
    const next = ok(setLook(pinkAll(), FILL, { cornerPct: 30 }, SPLIT_TRACK));
    expect(lookOf(next, FILL)).toEqual({ ...PINK, cornerPct: 30 });
    expect(lookOf(next, SPLIT)).toEqual(PINK);
    expect(lookOf(next, FIT)).toEqual(PINK);
    // Split and Fit still share their look, so they stay one record.
    expect(next.scenes.map((record) => [record.startSec, record.endSec])).toEqual([[0, 2], [2, 6]]);
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });

  test("Reset all same layout on Fill resets Fill only", () => {
    const next = ok(resetSameLayout(pinkAll(), ASPECT, SPLIT_TRACK, FILL, newId));
    expect(lookOf(next, FILL)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(lookOf(next, SPLIT)).toEqual(PINK);
    expect(lookOf(next, FIT)).toEqual(PINK);
  });

  test("Apply from a scene whose look came from the wider record keeps that scene's look and spreads it", () => {
    const track = [FILL, SPLIT, FIT, scene("fill2", 6, 8, "fill")];
    const next = ok(applyLookToSameLayout(pinkAll(), ASPECT, track, FILL, newId));
    expect(lookOf(next, FILL)).toEqual(PINK);
    expect(lookOf(next, track[3]!)).toEqual(PINK);
    expect(lookOf(next, SPLIT)).toEqual(PINK);
    expect(lookOf(next, FIT)).toEqual(PINK);
  });

  test("Apply onto a scene the wider record covered leaves the others pink", () => {
    const track = [FILL, SPLIT, FIT, scene("fill2", 4, 6, "fill")].slice(0, 3).map((target) => (target === FIT ? scene("fit", 4, 6, "fill") : target));
    const [first, other, third] = track as [LayoutTrackScene, LayoutTrackScene, LayoutTrackScene];
    const changed = ok(setLook(pinkAll(), first, { cornerPct: 9 }, track));
    const next = ok(applyLookToSameLayout(changed, ASPECT, track, first, newId));
    expect(lookOf(next, third)).toEqual({ ...PINK, cornerPct: 9 });
    expect(lookOf(next, other)).toEqual(PINK);
  });

  test("a change that alters no look is no edit, even though the records would be re-keyed", () => {
    expect(setLook(pinkAll(), FILL, pink, SPLIT_TRACK)).toBeNull();
    expect(resetSameLayout(defaultStudioBackground(), ASPECT, SPLIT_TRACK, FILL, newId)).toBeNull();
  });

  test("another ratio's record is never re-keyed", () => {
    const wide = { ...DEFAULT_BACKGROUND_LOOK, ...pink, id: "wide", aspectRatio: "16:9" as const, startSec: 0, endSec: 6 };
    const next = ok(setLook({ imageUrl: null, scenes: [wide] }, FILL, { cornerPct: 5 }, SPLIT_TRACK));
    expect(next.scenes.find((record) => record.id === "wide")).toEqual(wide);
  });
});

describe("a very short scene is a scene like any other", () => {
  // Evidence covers 0-5.94 of a 6 s clip: the plan adds an uncovered Fill tail of 0.06 s.
  const HEAD = scene("head", 0, 5.94, "fill");
  const TAIL = scene("tail", 5.94, 6, "fill");
  const GAP_TRACK = [HEAD, TAIL];

  test("is editable and keeps its own record", () => {
    expect(isEditableScene(TAIL)).toBe(true);
    const next = ok(setLook(defaultStudioBackground(), TAIL, pink, GAP_TRACK));
    expect(next.scenes).toHaveLength(1);
    expect(next.scenes[0]).toMatchObject({ startSec: 5.94, endSec: 6, ...pink });
    expect(lookOf(next, TAIL)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, ...pink });
    expect(lookOf(next, HEAD)).toEqual(DEFAULT_BACKGROUND_LOOK);
  });

  test("Apply reaches it and Reset clears it, with the buttons following", () => {
    const withHead = ok(setLook(defaultStudioBackground(), HEAD, pink, GAP_TRACK));
    expect(backgroundButtonStates(withHead, ASPECT, GAP_TRACK, HEAD)).toEqual({ canApply: true, canReset: true });
    const applied = ok(applyLookToSameLayout(withHead, ASPECT, GAP_TRACK, HEAD, newId));
    // Both scenes share the look and touch, so they are one record over the whole clip.
    expect(applied.scenes.map((record) => [record.startSec, record.endSec])).toEqual([[0, 6]]);
    expect(backgroundButtonStates(applied, ASPECT, GAP_TRACK, TAIL)).toEqual({ canApply: false, canReset: true });
    expect(ok(resetSameLayout(applied, ASPECT, GAP_TRACK, TAIL, newId)).scenes).toEqual([]);
  });
});

describe("records live on the timeline's millisecond grid", () => {
  // Evidence scenes at 0-2, 2-2.0004 and 2.0004-6: the middle one is shorter than one grid step.
  const FIRST = scene("first", 0, 2, "fill");
  const SLIVER = scene("sliver", 2, 2.0004, "fill");
  const LAST = scene("last", 2.0004, 6, "split");
  const GRID_TRACK = [FIRST, SLIVER, LAST];

  test("a scene shorter than one millisecond cannot be edited, and its buttons are off", () => {
    expect(isEditableScene(SLIVER)).toBe(false);
    expect(setLook(defaultStudioBackground(), SLIVER, pink, GRID_TRACK)).toBeNull();
    expect(backgroundButtonStates(defaultStudioBackground(), ASPECT, GRID_TRACK, SLIVER)).toEqual({ canApply: false, canReset: false });
  });

  test("a written record's range is rounded to the millisecond and still gives its scene the look", () => {
    const next = ok(setLook(defaultStudioBackground(), LAST, pink, GRID_TRACK));
    expect(next.scenes.map((record) => [record.startSec, record.endSec])).toEqual([[2, 6]]);
    expect(lookOf(next, LAST)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, ...pink });
    expect(lookOf(next, FIRST)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });
});

describe("Apply to all same layout", () => {
  test("writes A's look to every other Fill scene and not to the Split scene", () => {
    const withA = ok(setLook(defaultStudioBackground(), A, pink));
    const next = ok(applyLookToSameLayout(withA, ASPECT, TRACK, A, newId));
    const expected = { ...DEFAULT_BACKGROUND_LOOK, ...pink };
    expect(lookOf(next, A)).toEqual(expected);
    expect(lookOf(next, B)).toEqual(expected);
    expect(lookOf(next, D)).toEqual(expected);
    expect(lookOf(next, C)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(backgroundLookAt(next, ASPECT, 8, 12)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });

  test("replaces the other scenes' own looks and leaves another layout's look alone", () => {
    let background = ok(setLook(defaultStudioBackground(), A, pink));
    background = ok(setLook(background, B, { style: "none", paddingPct: 9 }));
    background = ok(setLook(background, C, { cornerPct: 21 }));
    const next = ok(applyLookToSameLayout(background, ASPECT, TRACK, A, newId));
    expect(lookOf(next, B)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, ...pink });
    expect(lookOf(next, C)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, cornerPct: 21 });
  });

  test("applying the default look clears the other scenes' looks", () => {
    const background = ok(setLook(defaultStudioBackground(), B, pink));
    const next = ok(applyLookToSameLayout(background, ASPECT, TRACK, A, newId));
    expect(next.scenes).toEqual([]);
  });

  test("does nothing for a lone scene of its layout, or an inserted scene", () => {
    const withC = ok(setLook(defaultStudioBackground(), C, pink));
    expect(applyLookToSameLayout(withC, ASPECT, TRACK, C, newId)).toBeNull();
    expect(applyLookToSameLayout(withC, ASPECT, TRACK, INSERTED, newId)).toBeNull();
  });

  test("counts a layout scene split by an inserted scene once", () => {
    const first = { ...scene("s1", 0, 2, "fill"), editRange: { startSec: 0, endSec: 6 } };
    const inserted: LayoutTrackScene = { id: "i", startSec: 2, endSec: 3, layout: null, editRange: null };
    const second = { ...scene("s2", 3, 7, "fill"), editRange: { startSec: 0, endSec: 6 } };
    const track = [first, inserted, second];
    const background = ok(setLook(defaultStudioBackground(), first, pink, track));
    expect(backgroundButtonStates(background, ASPECT, track, first)).toEqual({ canApply: false, canReset: true });
  });
});

describe("Reset all same layout", () => {
  test("clears A and B, which are Fill, and not C, which is Split", () => {
    let background = ok(setLook(defaultStudioBackground(), A, pink));
    background = ok(setLook(background, B, { blur: 80 }));
    background = ok(setLook(background, C, { cornerPct: 21 }));
    const next = ok(resetSameLayout(background, ASPECT, TRACK, A, newId));
    expect(lookOf(next, A)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(lookOf(next, B)).toEqual(DEFAULT_BACKGROUND_LOOK);
    expect(lookOf(next, C)).toEqual({ ...DEFAULT_BACKGROUND_LOOK, cornerPct: 21 });
    expect(next.scenes).toHaveLength(1);
  });

  test("resets the layout of the scene it is asked from, even when that scene is already default", () => {
    const background = ok(setLook(defaultStudioBackground(), B, pink));
    expect(lookOf(ok(resetSameLayout(background, ASPECT, TRACK, A, newId)), B)).toEqual(DEFAULT_BACKGROUND_LOOK);
  });

  test("does nothing when every scene of the layout is already default", () => {
    expect(resetSameLayout(defaultStudioBackground(), ASPECT, TRACK, A, newId)).toBeNull();
  });
});

describe("when the buttons are enabled", () => {
  const states = (background: StudioBackground, target: LayoutTrackScene | null, track = TRACK) =>
    backgroundButtonStates(background, ASPECT, track, target);

  test("both are off when every scene is at the default", () => {
    expect(states(defaultStudioBackground(), A)).toEqual({ canApply: false, canReset: false });
  });

  test("a changed scene turns both on while another scene of its layout differs", () => {
    const background = ok(setLook(defaultStudioBackground(), A, pink));
    expect(states(background, A)).toEqual({ canApply: true, canReset: true });
    // From B, which is at the default, there is nothing to copy beyond itself, but A is still resettable.
    expect(states(background, B)).toEqual({ canApply: true, canReset: true });
  });

  test("Apply turns off once every scene of the layout matches, and Reset stays on", () => {
    const background = ok(applyLookToSameLayout(ok(setLook(defaultStudioBackground(), A, pink)), ASPECT, TRACK, A, newId));
    expect(states(background, A)).toEqual({ canApply: false, canReset: true });
  });

  test("a single scene of its layout cannot apply, but can reset when changed", () => {
    expect(states(defaultStudioBackground(), C)).toEqual({ canApply: false, canReset: false });
    const background = ok(setLook(defaultStudioBackground(), C, pink));
    expect(states(background, C)).toEqual({ canApply: false, canReset: true });
  });

  test("a change to another layout does not enable this layout's buttons", () => {
    const background = ok(setLook(defaultStudioBackground(), C, pink));
    expect(states(background, A)).toEqual({ canApply: false, canReset: false });
  });

  test("a scene the track cannot edit, and no scene, have both off", () => {
    const background = ok(setLook(defaultStudioBackground(), A, pink));
    expect(states(background, INSERTED)).toEqual({ canApply: false, canReset: false });
    expect(states(background, null)).toEqual({ canApply: false, canReset: false });
  });

  test("a single whole-clip scene, as before evidence exists, can be edited and reset", () => {
    const whole = scene("whole", 0, 20, "fill");
    const background = ok(setLook(defaultStudioBackground(), whole, pink, [whole]));
    expect(states(background, whole, [whole])).toEqual({ canApply: false, canReset: true });
  });
});

describe("isHttpUrl", () => {
  test("accepts http(s) only", () => {
    expect(isHttpUrl("https://example.com/a.jpg")).toBe(true);
    expect(isHttpUrl("http://example.com/a.jpg")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isHttpUrl("example.com/a.jpg")).toBe(false);
  });
});
