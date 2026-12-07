import { describe, expect, test } from "bun:test";
import {
  buildClipCutPlan,
  captionPresetSchema,
  DEFAULT_LAYOUT_PREFERENCES,
  editorDocumentSchema,
  type SourceRange,
  studioEditsSchema,
} from "@narriflow/validators";
import { planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import {
  LAYOUT_SLICE_MAX_TRACK_KEYS,
  LAYOUT_TRACK_JUMP,
  projectLayoutEvidence,
} from "./layout-evidence-projection";

const SOURCE = { identity: "source:projection", kind: "video" as const, width: 1920, height: 1080 };
const VERTICAL = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };

/** The clip plays source seconds 10..22; evidence analysed 6..26 (the padded window). */
const CLIP = { startSec: 10, endSec: 22 };
const RANGE = { startSec: 6, endSec: 26 };

const solo = (cx: number, track: { timeSec: number; cx: number; cy: number }[] = []) => ({ cx, track });
/** One person, then two, then one, in source time. */
const SCENES = [
  { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
  { startSec: 12, endSec: 18, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
  { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
] as const;

function documentFor(
  deletedRanges: SourceRange[] = [],
  window: { startSec: number; endSec: number } = CLIP,
  studioEdits: Record<string, unknown> = {},
) {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: window.startSec,
    clipEndSec: window.endSec,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(studioEdits),
    brollUrl: null,
    deletedRanges,
  });
}

function project(
  deletedRanges: SourceRange[] = [],
  options: { window?: { startSec: number; endSec: number }; scenes?: Parameters<typeof layoutEvidenceFixture>[0]["scenes"]; range?: typeof RANGE } = {},
) {
  const window = options.window ?? CLIP;
  const cutPlan = buildClipCutPlan(deletedRanges, window);
  const evidence = layoutEvidenceFixture({
    sourceIdentity: SOURCE.identity,
    document: documentFor(deletedRanges, window),
    range: options.range ?? RANGE,
    scenes: options.scenes ?? SCENES,
  });
  const projection = projectLayoutEvidence({
    evidence,
    segments: cutPlan.segments,
    editedDurationSec: cutPlan.editedDurationSec,
    window,
  });
  return { projection, cutPlan, evidence };
}

function plan(deletedRanges: SourceRange[], studioEdits: Record<string, unknown> = {}, window = CLIP, scenes?: Parameters<typeof layoutEvidenceFixture>[0]["scenes"], range = RANGE) {
  const document = documentFor(deletedRanges, window, studioEdits);
  const result = planClipComposition({
    document,
    source: SOURCE,
    evidence: { layout: layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, range, scenes: scenes ?? SCENES }) },
    assets: { backgroundImage: { state: "missing" } },
    targets: [VERTICAL],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result;
}

function expectContiguous(scenes: readonly { startSec: number; endSec: number }[], durationSec: number) {
  expect(scenes[0]!.startSec).toBe(0);
  for (const [index, scene] of scenes.entries()) {
    expect(scene.endSec).toBeGreaterThan(scene.startSec);
    if (index > 0) expect(scene.startSec).toBe(scenes[index - 1]!.endSec);
  }
  expect(scenes.at(-1)!.endSec).toBeCloseTo(durationSec, 9);
}

const close = (actual: number, expected: number) => expect(actual).toBeCloseTo(expected, 9);
const bounds = (scenes: readonly { index: number; startSec: number; endSec: number }[]) =>
  scenes.map((scene) => [scene.index, scene.startSec, scene.endSec]);

describe("projectLayoutEvidence", () => {
  test("an uncut clip clips the padded range to its window", () => {
    const { projection } = project();
    expect(bounds(projection.scenes)).toEqual([[0, 0, 2], [1, 2, 8], [2, 8, 12]]);
    expect(projection.hasGap).toBe(false);
  });

  test("a cut inside a scene keeps the scene whole: no new scene, one slice", () => {
    const { projection, cutPlan } = project([{ startSec: 14, endSec: 15 }]);
    expect(bounds(projection.scenes)).toEqual([[0, 0, 2], [1, 2, 7], [2, 7, 11]]);
    expect(projection.scenes.map((scene) => scene.slices.length)).toEqual([1, 1, 1]);
    expectContiguous(projection.scenes, cutPlan.editedDurationSec);
  });

  test("a fully cut scene disappears", () => {
    const { projection, cutPlan } = project([{ startSec: 12, endSec: 18 }]);
    expect(bounds(projection.scenes)).toEqual([[0, 0, 2], [2, 2, 6]]);
    expectContiguous(projection.scenes, cutPlan.editedDurationSec);
  });

  test("a trim clips the edge scenes", () => {
    const { projection } = project([], { window: { startSec: 13, endSec: 20 } });
    expect(bounds(projection.scenes)).toEqual([[1, 0, 5], [2, 5, 7]]);
  });

  test("each scene exposes the source time of its first kept frame, after sliver absorption", () => {
    const source = (deleted: SourceRange[], options: Parameters<typeof project>[1] = {}) =>
      project(deleted, options).projection.scenes.map((scene) => [scene.index, scene.sourceStartSec]);
    expect(source([])).toEqual([[0, 10], [1, 12], [2, 18]]);
    // A trim moves the first scene's frame, not the others'.
    expect(source([], { window: { startSec: 13, endSec: 20 } })).toEqual([[1, 13], [2, 18]]);
    // A cut across a scene start: the boundary sits on the join, at the first frame kept after it.
    expect(source([{ startSec: 11, endSec: 13 }])).toEqual([[0, 10], [1, 13], [2, 18]]);
    // Scene 1 (12..18) keeps 0.2 s, joins scene 2, and the boundary is where scene 1's footage starts.
    expect(source([{ startSec: 12.1, endSec: 17.9 }])).toEqual([[0, 10], [2, 12]]);
  });

  test("a scene a trim or cut leaves under 0.25 s joins its neighbour", () => {
    const head = project([], { window: { startSec: 11.9, endSec: 22 } }).projection;
    expect(head.scenes.map((scene) => scene.index)).toEqual([1, 2]);
    close(head.scenes[0]!.endSec, 6.1);
    expect(head.scenes[0]!.startSec).toBe(0);
    const tail = project([], { window: { startSec: 10, endSec: 18.1 } }).projection;
    expect(tail.scenes.map((scene) => scene.index)).toEqual([0, 1]);
    close(tail.scenes[1]!.endSec, 8.1);
    // A source shot of 0.2 s at the clip's own edge needs no trim to join its neighbour.
    const edge = project([], {
      window: { startSec: 6, endSec: 20 },
      range: { startSec: 6, endSec: 26 },
      scenes: [
        { startSec: 6, endSec: 6.2, subjects: [solo(0.5)] },
        { startSec: 6.2, endSec: 26, subjects: [solo(0.5)] },
      ],
    }).projection;
    expect(edge.scenes.map((scene) => scene.index)).toEqual([1]);
    expect(edge.scenes[0]!.startSec).toBe(0);
    // A cut that leaves 0.2 s of the middle scene in two kept parts.
    const middle = project([{ startSec: 12.12, endSec: 17.92 }]);
    expect(middle.projection.scenes.map((scene) => scene.index)).toEqual([0, 2]);
    expectContiguous(middle.projection.scenes, middle.cutPlan.editedDurationSec);
  });

  test("a scene bound after a cut keeps its frame precision", () => {
    const { projection } = project([{ startSec: 12, endSec: 13 }], {
      scenes: [
        { startSec: 6, endSec: 14.933333, subjects: [solo(0.5)] },
        { startSec: 14.933333, endSec: 26, subjects: [solo(0.5)] },
      ],
    });
    // 2 s kept before the cut, then 14.933333 - 13 into the second part.
    close(projection.scenes[0]!.endSec, 2 + 14.933333 - 13);
    expect(projection.scenes[0]!.endSec).not.toBe(3.933);
    expect(projection.scenes[1]!.startSec).toBe(projection.scenes[0]!.endSec);
  });

  test("subjects keep the whole shot's statistics", () => {
    const { projection, evidence } = project([{ startSec: 12, endSec: 15 }], {
      scenes: [
        { startSec: 6, endSec: 26, subjects: [{ cx: 0.4, h: 0.31, presence: 0.8, speechShare: 0.6 }] },
      ],
    });
    expect(projection.scenes).toHaveLength(1);
    expect(projection.scenes[0]!.scene).toBe(evidence.scenes[0]!);
  });

  test("a clip extended past the analysed range gets one gap scene for the uncovered tail", () => {
    const { projection, cutPlan } = project([], { window: { startSec: 10, endSec: 32 } });
    expect(projection.hasGap).toBe(true);
    expect(bounds(projection.scenes)).toEqual([[0, 0, 2], [1, 2, 8], [2, 8, 16], [4, 16, 22]]);
    expect(projection.scenes[3]).toMatchObject({ gap: true });
    expect(projection.scenes[3]!.scene.subjects).toEqual([]);
    expectContiguous(projection.scenes, cutPlan.editedDurationSec);
  });

  test("a clip extended before the range gets a head gap", () => {
    const { projection } = project([], { window: { startSec: 2, endSec: 12 } });
    expect(bounds(projection.scenes)).toEqual([[3, 0, 4], [0, 4, 10]]);
    expect(projection.scenes[0]!.gap).toBe(true);
  });

  test("extending into a part that is then cut leaves no gap", () => {
    const { projection } = project([{ startSec: 26, endSec: 32 }], { window: { startSec: 10, endSec: 32 } });
    expect(projection.hasGap).toBe(false);
  });

  test("random cuts leave scenes contiguous over the edited duration", () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    for (let run = 0; run < 300; run += 1) {
      const ranges = Array.from({ length: Math.floor(random() * 5) }, () => {
        const startSec = 8 + random() * 16;
        return { startSec, endSec: startSec + 0.05 + random() * 4 };
      });
      const window = { startSec: 9 + random() * 2, endSec: 21 + random() * 6 };
      const { projection, cutPlan } = project(ranges, { window });
      if (cutPlan.isEmpty) continue;
      expectContiguous(projection.scenes, cutPlan.editedDurationSec);
      for (const scene of projection.scenes) {
        expect(scene.slices[0]!.startSec).toBe(scene.startSec);
        expect(scene.slices.at(-1)!.endSec).toBe(scene.endSec);
      }
    }
  });
});

describe("projected tracks", () => {
  const drifting = (keys: readonly [number, number][]) =>
    keys.map(([timeSec, cx]) => ({ timeSec, cx, cy: 0.4 }));

  test("keys on kept footage shift to edited time; a quiet join becomes one key", () => {
    const { projection } = project([{ startSec: 14, endSec: 15 }], {
      scenes: [
        { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
        { startSec: 12, endSec: 18, subjects: [solo(0.3, drifting([[12, 0.3], [14, 0.32], [16, 0.34], [18, 0.36]]))] },
        { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
      ],
    });
    const scene = projection.scenes[1]!;
    expect(scene.slices).toHaveLength(1);
    const keys = [...scene.slices[0]!.tracks.values()][0]!;
    expect(keys.map((key) => key.timeSec)).toEqual([2, 4, 5, 7]);
    // The join key sits halfway between the 14 s and 15 s values.
    close(keys[1]!.cx, (0.32 + 0.33) / 2);
    close(keys[3]!.cx, 0.36);
  });

  test("a material jump at a cut join slices the scene; slices cover it and share its range", () => {
    const jumpy = drifting([[12, 0.2], [14.5, 0.2], [14.6, 0.7], [18, 0.7]]);
    expect(0.5).toBeGreaterThan(LAYOUT_TRACK_JUMP);
    const { projection } = project([{ startSec: 14, endSec: 15 }], {
      scenes: [
        { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
        { startSec: 12, endSec: 18, subjects: [solo(0.2, jumpy)] },
        { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
      ],
    });
    const scene = projection.scenes[1]!;
    expect([scene.startSec, scene.endSec]).toEqual([2, 7]);
    expect(scene.slices.map((slice) => [slice.startSec, slice.endSec])).toEqual([[2, 4], [4, 7]]);
    const [first, second] = scene.slices.map((slice) => [...slice.tracks.values()][0]!);
    expect(first!.map((key) => key.timeSec)).toEqual([2, 4]);
    expect(first!.every((key) => key.cx === 0.2)).toBe(true);
    expect(second![0]!.timeSec).toBe(4);
    expect(second!.at(-1)!.timeSec).toBe(7);
    expect(second!.every((key) => key.cx > 0.5)).toBe(true);
  });

  test("a slice never holds more keys than the FFmpeg adapter takes, and keys strictly increase", () => {
    // Sixty short cuts through one drifting shot: each join is quiet, so the scene stays one slice.
    const cuts = Array.from({ length: 60 }, (_, index) => ({ startSec: 12.3 + index * 0.2, endSec: 12.35 + index * 0.2 }));
    const keys = drifting(Array.from({ length: 24 }, (_, index) => [12 + (index * 14) / 23, 0.3 + index * 0.001] as [number, number]));
    const { projection } = project(cuts, {
      scenes: [
        { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
        { startSec: 12, endSec: 26, subjects: [solo(0.3, keys)] },
      ],
    });
    for (const scene of projection.scenes) {
      for (const slice of scene.slices) {
        for (const track of slice.tracks.values()) {
          expect(track.length).toBeLessThanOrEqual(LAYOUT_SLICE_MAX_TRACK_KEYS);
          expect(track[0]!.timeSec).toBe(slice.startSec);
          expect(track.at(-1)!.timeSec).toBe(slice.endSec);
          for (const [index, key] of track.entries()) {
            if (index > 0) expect(key.timeSec).toBeGreaterThan(track[index - 1]!.timeSec);
          }
        }
      }
    }
    expect(projection.scenes[1]!.slices).toHaveLength(1);
    // The scene's keys outnumber the cap (two per kept part), so it did real work.
    expect([...projection.scenes[1]!.slices[0]!.tracks.values()][0]!.length).toBe(LAYOUT_SLICE_MAX_TRACK_KEYS);
  });

  test("a scene with no track slices nowhere", () => {
    const { projection } = project([{ startSec: 14, endSec: 15 }, { startSec: 16, endSec: 17 }]);
    expect(projection.scenes.every((scene) => scene.slices.length === 1 && scene.slices[0]!.tracks.size === 0)).toBe(true);
  });
});

describe("planClipComposition with projected evidence", () => {
  const kinds = (result: ReturnType<typeof plan>) => result.plan.targets[0]!.scenes.map((scene) => scene.layout?.kind);

  test("a cut inside a scene keeps the scene count, kinds and layout range", () => {
    const uncut = plan([]);
    const cut = plan([{ startSec: 14, endSec: 15 }]);
    expect(kinds(cut)).toEqual(kinds(uncut));
    expect(kinds(cut)).toEqual(["fill", "split", "fill"]);
    expect(cut.plan.targets[0]!.scenes.map((scene) => scene.layout?.range)).toEqual([
      { startSec: 0, endSec: 2 },
      { startSec: 2, endSec: 7 },
      { startSec: 7, endSec: 11 },
    ]);
    expect(cut.plan.notices.filter((notice) => notice.code.startsWith("layout_"))).toEqual([]);
  });

  test("scene ids follow the evidence scene index", () => {
    const result = plan([{ startSec: 12, endSec: 18 }]);
    expect(result.plan.targets[0]!.scenes.map((scene) => scene.id)).toEqual(["scene:vertical:0", "scene:vertical:2"]);
  });

  test("filler cuts through a two-person scene keep Split and one lane entry", () => {
    const fillers = Array.from({ length: 6 }, (_, index) => ({ startSec: 12.5 + index, endSec: 12.8 + index }));
    const result = plan(fillers);
    expect(kinds(result)).toEqual(["fill", "split", "fill"]);
  });

  test("a pin survives a cut and a trim", () => {
    const pin = (startSec: number, endSec: number) => ({
      layout: { preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: [{ id: "pin", aspectRatio: "9:16", startSec, endSec, layout: "fit" }] },
    });
    const cut = plan([{ startSec: 14, endSec: 15 }], pin(2, 7));
    expect(cut.plan.targets[0]!.scenes[1]!.layout).toMatchObject({ kind: "fit", source: "manual", editId: "pin" });
    const trimmed = plan([], pin(0, 5), { startSec: 13, endSec: 20 });
    expect(trimmed.plan.targets[0]!.scenes[0]!.layout).toMatchObject({ kind: "fit", source: "manual", editId: "pin" });
  });

  test("a clip extended 6 s past the range plans one Fill gap scene and a notice", () => {
    const result = plan([], {}, { startSec: 10, endSec: 32 });
    const scenes = result.plan.targets[0]!.scenes;
    expect(scenes).toHaveLength(4);
    expect(scenes[3]!.layout).toMatchObject({ kind: "fill", source: "ai", range: { startSec: 16, endSec: 22 } });
    expect(kinds(result).slice(0, 3)).toEqual(["fill", "split", "fill"]);
    expect(result.plan.notices).toContainEqual(
      expect.objectContaining({ code: "layout_partial_coverage", fidelity: "degraded", targetId: "vertical" }),
    );
  });

  test("slices of one scene carry the whole scene's range and distinct ids", () => {
    const jumpy = [[12, 0.2], [14.5, 0.2], [14.6, 0.7], [18, 0.7]].map(([timeSec, cx]) => ({ timeSec: timeSec!, cx: cx!, cy: 0.4 }));
    const result = plan([{ startSec: 14, endSec: 15 }], {}, CLIP, [
      { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
      { startSec: 12, endSec: 18, subjects: [solo(0.2, jumpy)] },
      { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
    ]);
    const scenes = result.plan.targets[0]!.scenes;
    expect(scenes.map((scene) => scene.id)).toEqual(["scene:vertical:0", "scene:vertical:1.0", "scene:vertical:1.1", "scene:vertical:2"]);
    expect(scenes[1]!.layout!.range).toEqual({ startSec: 2, endSec: 7 });
    expect(scenes[2]!.layout!.range).toEqual({ startSec: 2, endSec: 7 });
    expect([scenes[1]!.endSec, scenes[2]!.startSec]).toEqual([4, 4]);
    const layer = scenes[2]!.layers.find((candidate) => candidate.kind === "source-video");
    expect(layer && "sourceCropTrack" in layer ? layer.sourceCropTrack?.length : 0).toBeGreaterThan(1);
  });
});

describe("track slicing edge cases", () => {
  const key = (timeSec: number, cx: number, cy = 0.4) => ({ timeSec, cx, cy });

  test.each([
    ["cx", "exactly the jump", [0.02, 0.4], [0.04, 0.4], 1],
    ["cx", "below the jump", [0.02, 0.4], [0.0399, 0.4], 1],
    ["cx", "above the jump", [0.02, 0.4], [0.0401, 0.4], 2],
    ["cy", "exactly the jump", [0.5, 0.02], [0.5, 0.04], 1],
    ["cy", "below the jump", [0.5, 0.02], [0.5, 0.0399], 1],
    ["cy", "above the jump", [0.5, 0.02], [0.5, 0.0401], 2],
  ] as const)("a %s move %s at a cut join", (_axis, _name, before, after, slices) => {
    // The subject holds `before` until 14.5, then `after` from 14.6: the cut 14..15 puts them side by side.
    const track = [key(12, ...before), key(14.5, ...before), key(14.6, ...after), key(18, ...after)];
    const { projection } = project([{ startSec: 14, endSec: 15 }], {
      scenes: [
        { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
        { startSec: 12, endSec: 18, subjects: [solo(0.2, track)] },
        { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
      ],
    });
    expect(LAYOUT_TRACK_JUMP).toBe(0.02);
    expect(projection.scenes[1]!.slices).toHaveLength(slices);
  });

  test("a trim interpolates the first and last keys at the window bounds", () => {
    const track = [key(12, 0.3), key(14, 0.32), key(16, 0.34), key(18, 0.36)];
    const { projection } = project([], {
      window: { startSec: 13, endSec: 17 },
      scenes: [
        { startSec: 6, endSec: 12, subjects: [solo(0.5)] },
        { startSec: 12, endSec: 18, subjects: [solo(0.3, track)] },
        { startSec: 18, endSec: 26, subjects: [solo(0.5)] },
      ],
    });
    expect(bounds(projection.scenes)).toEqual([[1, 0, 4]]);
    const keys = [...projection.scenes[0]!.slices[0]!.tracks.values()][0]!;
    // Source 13 s is halfway between the 12 s and 14 s keys; 17 s is halfway between 16 s and 18 s.
    expect(keys.map((item) => item.timeSec)).toEqual([0, 1, 3, 4]);
    close(keys[0]!.cx, 0.31);
    close(keys[1]!.cx, 0.32);
    close(keys.at(-1)!.cx, 0.35);
  });

  test("head and tail gaps at once keep the evidence scenes and a pin on them", () => {
    const pin = {
      layout: { preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: [{ id: "pin", aspectRatio: "9:16", startSec: 6, endSec: 12, layout: "fit" }] },
    };
    // The clip plays 2..32, the evidence covers 6..26: 4 s uncovered before it and 6 s after.
    const result = plan([], pin, { startSec: 2, endSec: 32 });
    const scenes = result.plan.targets[0]!.scenes;
    expect(scenes.map((scene) => scene.id)).toEqual([
      "scene:vertical:3", "scene:vertical:0", "scene:vertical:1", "scene:vertical:2", "scene:vertical:4",
    ]);
    expectContiguous(scenes, result.plan.editedDurationSec);
    // Edited time: head gap 0..4, evidence scenes 4..10, 10..16 and 16..24, tail gap 24..30. The pin (6..12, midpoint 9)
    // rides on the first evidence scene; neither gap takes it.
    expect(scenes[0]!.layout).toMatchObject({ kind: "fill", source: "ai" });
    expect(scenes[4]!.layout).toMatchObject({ kind: "fill", source: "ai" });
    expect(scenes[1]!.layout).toMatchObject({ kind: "fit", source: "manual", editId: "pin" });
    expect(scenes.filter((scene) => scene.layout?.source === "manual")).toHaveLength(1);
    expect(result.plan.notices.filter((notice) => notice.code === "layout_partial_coverage")).toHaveLength(1);
  });
});
