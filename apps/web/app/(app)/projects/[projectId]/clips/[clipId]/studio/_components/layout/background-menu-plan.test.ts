import { describe, expect, test } from "bun:test";
import {
  type CompositionTargetPlan,
  layoutEvidenceFixture,
  planClipComposition,
} from "@narriflow/composition-plan";
import {
  captionPresetSchema,
  DEFAULT_BACKGROUND_LOOK,
  editorDocumentSchema,
  type StudioBackground,
  studioBackgroundSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import { applyLookToSameLayout, resetSameLayout, setSceneLook } from "./background-menu-model";
import { layoutTrackScenes, type LayoutTrackScene } from "./layout-menu-model";

/** The Background menu against the real composition plan: the track the menu reads, and what the plan draws from its edits. */

const SOURCE = { identity: "source:menu", kind: "video" as const, width: 1920, height: 1080 };
const VERTICAL = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
const ASPECT = "9:16";
const PINK = { ...DEFAULT_BACKGROUND_LOOK, style: "color" as const, color: "#FF00AA", paddingPct: 4 };

type EvidenceScene = { startSec: number; endSec: number; subjects: { cx: number }[] };

function planFor(background: StudioBackground, clipEndSec: number, scenes: EvidenceScene[], range?: { startSec: number; endSec: number }) {
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({ background }),
    brollUrl: null,
    deletedRanges: [],
  });
  const result = planClipComposition({
    document,
    source: SOURCE,
    evidence: { layout: layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, scenes, ...(range ? { range } : {}) }) },
    assets: { backgroundImage: { state: "missing" } },
    targets: [VERTICAL],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const target = result.plan.targets[0] as CompositionTargetPlan;
  return { target, track: layoutTrackScenes(target.scenes) };
}

/** What the plan draws for a scene: its background fill, and where and how its tiles sit. */
function rendered(target: CompositionTargetPlan, startSec: number) {
  const scene = target.scenes.find((candidate) => candidate.startSec === startSec);
  if (!scene) throw new Error(`no scene at ${startSec}`);
  return {
    background: scene.layers.find((layer) => layer.kind === "background") ?? null,
    tiles: scene.layers.flatMap((layer) =>
      layer.kind === "source-video" ? [{ destination: layer.destination, mask: layer.mask ?? null }] : [],
    ),
  };
}

const ok = <T,>(value: T | "limit" | null): T => {
  if (value === null || value === "limit") throw new Error(`expected an edit, got ${value}`);
  return value;
};
let counter = 0;
const newId = () => `id-${++counter}`;
const wholeClip = (id: string, endSec: number, look = PINK) => ({ id, aspectRatio: ASPECT as const, startSec: 0, endSec, ...look });

describe("a very short uncovered tail, planned for real", () => {
  // A pink look on the whole 6 s clip. Evidence covers 0-5.94 with two speakers, so the plan has a Split scene and a 0.06 s Fill tail.
  const background = studioBackgroundSchema.parse({ scenes: [wholeClip("whole", 6)] });
  const evidence = [{ startSec: 0, endSec: 5.94, subjects: [{ cx: 0.25 }, { cx: 0.75 }] }];
  const before = planFor(background, 6, evidence, { startSec: 0, endSec: 5.94 });
  const [split, tail] = before.track as [LayoutTrackScene, LayoutTrackScene];

  test("the plan has the Split scene and the short tail, both drawing the inherited pink", () => {
    expect(split.layout?.kind).toBe("split");
    expect(tail.layout?.kind).toBe("fill");
    expect(tail.editRange!.endSec - tail.editRange!.startSec).toBeLessThan(0.075);
    expect(rendered(before.target, 5.94).background).toMatchObject({ fill: { kind: "color", color: "#FF00AA" } });
    expect(rendered(before.target, 0).background).toMatchObject({ fill: { kind: "color", color: "#FF00AA" } });
  });

  test("editing Corner on Split leaves the tail rendering as it did", () => {
    const next = ok(setSceneLook(background, ASPECT, before.track, split, { cornerPct: 30 }, newId));
    const after = planFor(next, 6, evidence, { startSec: 0, endSec: 5.94 });
    expect(rendered(after.target, 5.94)).toEqual(rendered(before.target, 5.94));
    expect(rendered(after.target, 0)).not.toEqual(rendered(before.target, 0));
  });

  test("resetting Split leaves the tail rendering as it did", () => {
    const next = ok(resetSameLayout(background, ASPECT, before.track, split, newId));
    const after = planFor(next, 6, evidence, { startSec: 0, endSec: 5.94 });
    expect(rendered(after.target, 5.94)).toEqual(rendered(before.target, 5.94));
    expect(rendered(after.target, 0).background).toBeNull();
  });

  test("the tail takes edits of its own, in a record of its own", () => {
    const next = ok(setSceneLook(background, ASPECT, before.track, tail, { cornerPct: 20 }, newId));
    expect(next.scenes.map((record) => [record.startSec, record.endSec, record.cornerPct])).toEqual([
      [0, 5.94, 0],
      [5.94, 6, 20],
    ]);
    const after = planFor(next, 6, evidence, { startSec: 0, endSec: 5.94 });
    expect(rendered(after.target, 0)).toEqual(rendered(before.target, 0));
    expect(rendered(after.target, 5.94)).not.toEqual(rendered(before.target, 5.94));
  });
});

describe("a shared record at the global cap, planned for real", () => {
  // 12 s: Fill 0-4, Split 4-8, Fit 8-12. One 9:16 record covers the clip, and 127 records of another ratio partition it.
  const evidence = [
    { startSec: 0, endSec: 4, subjects: [{ cx: 0.5 }] },
    { startSec: 4, endSec: 8, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
    { startSec: 8, endSec: 12, subjects: [{ cx: 0.2 }, { cx: 0.4 }, { cx: 0.6 }, { cx: 0.8 }] },
  ];
  const step = 12 / 127;
  const wide = Array.from({ length: 127 }, (_, at) => ({
    ...PINK,
    id: `wide-${at}`,
    aspectRatio: "16:9" as const,
    startSec: at * step,
    endSec: at === 126 ? 12 : (at + 1) * step,
    paddingPct: 1 + (at % 2),
  }));
  const background = studioBackgroundSchema.parse({ scenes: [wholeClip("shared", 12), ...wide] });
  const { target, track } = planFor(background, 12, evidence);
  const [fill, splitScene, fit] = track as [LayoutTrackScene, LayoutTrackScene, LayoutTrackScene];

  test("the state is valid, at the cap, and the plan shares one look across the three scenes", () => {
    expect(background.scenes).toHaveLength(128);
    expect(track.map((scene) => scene.layout?.kind)).toEqual(["fill", "split", "fit"]);
    for (const startSec of [0, 4, 8]) expect(rendered(target, startSec).background).toMatchObject({ fill: { kind: "color", color: "#FF00AA" } });
  });

  test("Reset all same layout on Fill succeeds: Split and Fit stay one record", () => {
    const next = ok(resetSameLayout(background, ASPECT, track, fill, newId));
    expect(next.scenes).toHaveLength(128);
    expect(next.scenes.filter((record) => record.aspectRatio === ASPECT).map((record) => [record.startSec, record.endSec])).toEqual([[4, 12]]);
    expect(next.scenes.filter((record) => record.aspectRatio === "16:9")).toEqual(background.scenes.filter((record) => record.aspectRatio === "16:9"));
    expect(studioBackgroundSchema.safeParse(next).success).toBe(true);
  });

  test("a change that alters nothing is no edit, not a limit", () => {
    expect(setSceneLook(background, ASPECT, track, fill, { cornerPct: 0 }, newId)).toBeNull();
    expect(setSceneLook(background, ASPECT, track, splitScene, { style: "color" }, newId)).toBeNull();
    expect(applyLookToSameLayout(background, ASPECT, track, fit, newId)).toBeNull();
  });

  test("a change that needs a record beyond the cap is a limit", () => {
    expect(setSceneLook(background, ASPECT, track, splitScene, { cornerPct: 9 }, newId)).toBe("limit");
  });
});
