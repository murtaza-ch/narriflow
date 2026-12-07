import { describe, expect, test } from "bun:test";
import {
  captionPresetSchema,
  editorDocumentSchema,
  type SourceRange,
  studioEditsSchema,
} from "@narriflow/validators";
import { planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import { maxSeamDurationSec, planSeams } from "./seams";

const SOURCE = { identity: "source:seams", kind: "video" as const, width: 1920, height: 1080 };
const VERTICAL = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
const WINDOW = { startSec: 10, endSec: 50 };
/** The source's long layout scenes: boundaries at source 20 s and 35 s. */
const SCENES = [
  { startSec: 0, endSec: 20 },
  { startSec: 20, endSec: 35 },
  { startSec: 35, endSec: 100 },
];
const RANGE = { startSec: 0, endSec: 100 };

const colorScene = (id: string, anchorSec: number, durationSec = 2) => ({
  id,
  schemaVersion: 1 as const,
  anchorSec,
  durationSec,
  content: { kind: "color" as const, color: "#111827" },
  motion: { entrance: "none" as const, exit: "none" as const },
  templateSnapshot: null,
});

interface Scenario {
  deleted?: SourceRange[];
  window?: { startSec: number; endSec: number };
  scenes?: { startSec: number; endSec: number }[];
  studioEdits?: Record<string, unknown>;
  sceneBlocks?: ReturnType<typeof colorScene>[];
  broll?: { startSec: number; endSec: number }[];
  target?: Parameters<typeof planClipComposition>[0]["targets"][number];
  source?: typeof SOURCE | { identity: string; kind: "audio"; width: 0; height: 0 };
}

function build(scenario: Scenario = {}) {
  const window = scenario.window ?? WINDOW;
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: window.startSec,
    clipEndSec: window.endSec,
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(scenario.studioEdits ?? {}),
    brollUrl: null,
    deletedRanges: scenario.deleted ?? [],
    sceneBlocks: scenario.sceneBlocks ?? [],
  });
  const source = scenario.source ?? SOURCE;
  const result = planClipComposition({
    document,
    source,
    evidence: {
      layout: layoutEvidenceFixture({
        sourceIdentity: source.identity,
        document,
        range: RANGE,
        scenes: scenario.scenes ?? SCENES,
      }),
    },
    assets: {
      backgroundImage: { state: "missing" },
      ...(scenario.broll
        ? {
            broll: {
              state: "available" as const,
              placements: scenario.broll.map((range, index) => ({
                id: `broll-${index}`,
                ref: `broll:${index}`,
                kind: "video" as const,
                ...range,
              })),
            },
          }
        : {}),
    },
    targets: [scenario.target ?? VERTICAL],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

const seamsOf = (scenario: Scenario = {}) => build(scenario).seams;
const auto = (type = "flash-white") => ({ transitions: { auto: { enabled: true, type }, seams: [] } });
const record = (sourceMs: number, type: string, durationSec = 0.5) => ({ sourceMs, type, durationSec });

describe("seams", () => {
  test("a layout boundary is a seam keyed on the source time of the first kept frame", () => {
    const seams = seamsOf();
    expect(seams.map((seam) => [seam.sourceMs, seam.editedSec, seam.kind])).toEqual([
      [20000, 10, "layout"],
      [35000, 25, "layout"],
    ]);
    expect(seams.map((seam) => [seam.leftSec, seam.rightSec])).toEqual([
      [10, 15],
      [15, 15],
    ]);
  });

  test("the key is the boundary after sliver absorption, not the next scene's start", () => {
    // Scene B (20..25) keeps 0.2 s of footage after the cut, so it joins scene C and the layout boundary falls
    // at B's first kept frame (source 20 s), where C's own start is 25 s.
    const scenes = [
      { startSec: 0, endSec: 20 },
      { startSec: 20, endSec: 25 },
      { startSec: 25, endSec: 100 },
    ];
    const seams = seamsOf({ scenes, deleted: [{ startSec: 20.1, endSec: 24.9 }] });
    expect(seams.map((seam) => [seam.sourceMs, seam.kind])).toEqual([
      [20000, "layout"],
      [24900, "cut"],
    ]);
  });

  test("an edit cut makes a seam between identical layouts", () => {
    const seams = seamsOf({ scenes: [{ startSec: 0, endSec: 100 }], deleted: [{ startSec: 20, endSec: 22 }] });
    expect(seams).toHaveLength(1);
    expect(seams[0]).toMatchObject({ sourceMs: 22000, editedSec: 10, kind: "cut", leftSec: 10, rightSec: 28 });
  });

  test("a layout boundary and a cut within 50 ms are one seam, named by the cut", () => {
    const scenes = [
      { startSec: 0, endSec: 20.03 },
      { startSec: 20.03, endSec: 100 },
    ];
    const seams = seamsOf({ scenes, deleted: [{ startSec: 19, endSec: 20 }] });
    expect(seams).toHaveLength(1);
    expect(seams[0]).toMatchObject({ kind: "both", sourceMs: 20000, editedSec: 9 });
    // A boundary inside the removed footage collapses onto the join: the same seam.
    const collapsed = seamsOf({ deleted: [{ startSec: 19, endSec: 21 }] });
    expect(collapsed.map((seam) => [seam.sourceMs, seam.kind])).toEqual([
      [21000, "both"],
      [35000, "layout"],
    ]);
    // 60 ms apart is two seams.
    const apart = seamsOf({
      scenes: [
        { startSec: 0, endSec: 20.06 },
        { startSec: 20.06, endSec: 100 },
      ],
      deleted: [{ startSec: 19, endSec: 20 }],
    });
    expect(apart).toHaveLength(2);
  });

  test("a seam survives a trim: same key, new edited time", () => {
    const before = seamsOf().find((seam) => seam.sourceMs === 20000)!;
    const after = seamsOf({ window: { startSec: 12, endSec: 50 } }).find((seam) => seam.sourceMs === 20000)!;
    expect(before.editedSec).toBe(10);
    expect(after.editedSec).toBe(8);
    const record20 = { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "slide-left")] } };
    expect(build({ studioEdits: record20 }).seams[0]!.transition).toMatchObject({ type: "slide-left", source: "manual" });
    expect(build({ studioEdits: record20, window: { startSec: 12, endSec: 50 } }).seams[0]!.transition).toMatchObject({
      type: "slide-left",
    });
  });

  test("a record goes dormant when its seam is cut away and returns when restored", () => {
    const studioEdits = { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink")] } };
    expect(build({ studioEdits }).seams[0]!.transition).toMatchObject({ type: "wink" });
    // The cut moves the key to 25000 s: the record has no seam within 50 ms and is ignored.
    const cut = build({ studioEdits, deleted: [{ startSec: 15, endSec: 25 }] });
    expect(cut.seams.map((seam) => seam.sourceMs)).toEqual([25000, 35000]);
    expect(cut.seams.every((seam) => seam.transition === null)).toBe(true);
    expect(cut.targets[0]!.visualLayers.some((layer) => layer.kind === "picture_effects")).toBe(false);
    expect(build({ studioEdits, deleted: [] }).seams[0]!.transition).toMatchObject({ type: "wink" });
  });

  test("a record attaches to the nearest seam within 50 ms, one record per seam", () => {
    const edits = (...records: ReturnType<typeof record>[]) => ({
      transitions: { auto: { enabled: false, type: "flash-black" }, seams: records },
    });
    // 20030 matches the 20000 seam; 20100 is out of tolerance.
    expect(build({ studioEdits: edits(record(20030, "wink")) }).seams[0]!.transition).toMatchObject({ type: "wink" });
    expect(build({ studioEdits: edits(record(20100, "wink")) }).seams[0]!.transition).toBeNull();
    // Two records for one seam: the nearer wins, the other is dormant.
    const competing = build({ studioEdits: edits(record(19960, "wink"), record(20020, "stretch")) });
    expect(competing.seams[0]!.transition).toMatchObject({ type: "stretch" });
  });

  test("none opts a seam out of Auto transitions", () => {
    expect(build({ studioEdits: auto() }).seams.map((seam) => seam.transition?.source)).toEqual(["auto", "auto"]);
    const none = build({
      studioEdits: { transitions: { auto: { enabled: true, type: "flash-white" }, seams: [record(20000, "none")] } },
    });
    expect(none.seams.map((seam) => seam.transition?.type ?? null)).toEqual([null, "flash-white"]);
  });

  test("Auto needs both sides at least 1 s and either side at least 5 s", () => {
    const at = (windowEnd: number, boundary: number) =>
      seamsOf({
        window: { startSec: 10, endSec: windowEnd },
        scenes: [
          { startSec: 0, endSec: boundary },
          { startSec: boundary, endSec: 100 },
        ],
        studioEdits: auto(),
      })[0]!;
    // left 3, right 4: eligible, but neither side reaches 5 s.
    expect(at(17, 13)).toMatchObject({ eligible: true, transition: null });
    // left 3, right 5: auto.
    expect(at(18, 13)).toMatchObject({ eligible: true, transition: { type: "flash-white", durationSec: 0.5, source: "auto" } });
    // left 0.9: ineligible, however long the other side.
    expect(at(40, 10.9)).toMatchObject({ eligible: false, transition: null });
    // right 0.9
    expect(at(20.9, 20)).toMatchObject({ eligible: false, transition: null });
  });

  test("a disabled Auto fills nothing, a manual record still applies", () => {
    expect(build().seams.every((seam) => seam.transition === null)).toBe(true);
  });

  test("an ineligible or blocked seam never renders a transition, even with a record", () => {
    const edits = (sourceMs: number) => ({
      transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(sourceMs, "wink")] },
    });
    // Ineligible: left 0.5 s.
    const short = seamsOf({
      scenes: [
        { startSec: 0, endSec: 10.5 },
        { startSec: 10.5, endSec: 100 },
      ],
      studioEdits: edits(10500),
    })[0]!;
    expect(short).toMatchObject({ eligible: false, blockedBy: null, transition: null });
    // The record stays stored: a longer left side brings it back.
    const longer = seamsOf({
      scenes: [
        { startSec: 0, endSec: 12 },
        { startSec: 12, endSec: 100 },
      ],
      studioEdits: edits(12000),
    })[0]!;
    expect(longer.transition).toMatchObject({ type: "wink" });
  });

  test("a Scene Block anchored at the seam blocks it", () => {
    const [blocked, free] = seamsOf({ sceneBlocks: [colorScene("a1000000-0000-4000-8000-000000000001", 10)], studioEdits: auto() });
    expect(blocked).toMatchObject({ blockedBy: "scene_block", eligible: true, transition: null });
    expect(free).toMatchObject({ blockedBy: null, transition: { source: "auto" } });
    // The block shifts the second seam on the composition clock only.
    expect(free!.editedSec).toBe(25);
    expect(free!.compositionSec).toBe(27);
    // A block elsewhere does not block.
    const away = seamsOf({ sceneBlocks: [colorScene("a1000000-0000-4000-8000-000000000001", 12)] });
    expect(away.map((seam) => seam.blockedBy)).toEqual([null, null]);
  });

  test("B-roll covering the seam blocks it", () => {
    const [covered, free] = seamsOf({ broll: [{ startSec: 9, endSec: 11 }], studioEdits: auto() });
    expect(covered).toMatchObject({ blockedBy: "broll", transition: null });
    expect(free!.blockedBy).toBeNull();
    expect(seamsOf({ broll: [{ startSec: 11, endSec: 13 }] })[0]!.blockedBy).toBeNull();
    // B-roll that starts or ends exactly at the seam does not cover it.
    expect(seamsOf({ broll: [{ startSec: 10, endSec: 12 }] })[0]!.blockedBy).toBeNull();
    expect(seamsOf({ broll: [{ startSec: 8, endSec: 10 }] })[0]!.blockedBy).toBeNull();
  });

  test("the duration is capped at half the shorter side and at 5 s", () => {
    expect(maxSeamDurationSec(12, 20)).toBe(5);
    expect(maxSeamDurationSec(8, 20)).toBe(4);
    expect(maxSeamDurationSec(3, 20)).toBe(1.5);
    expect(maxSeamDurationSec(20, 1)).toBe(0.5);
    // Seam at edited 10 (left 10, right 15) and 25 (left 15, right 15): a long stored record is capped at 5.
    const seams = seamsOf({
      studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink", 5)] } },
      window: { startSec: 17, endSec: 50 },
    });
    // left 3 s: half the shorter side.
    expect(seams[0]).toMatchObject({ leftSec: 3, maxDurationSec: 1.5, transition: { durationSec: 1.5 } });
    // A shorter record is kept as stored.
    const short = seamsOf({
      studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink", 0.8)] } },
    });
    expect(short[0]!.transition!.durationSec).toBe(0.8);
  });

  test("an audio source has no seams and no picture layers", () => {
    const plan = build({
      source: { identity: "audio:1", kind: "audio", width: 0, height: 0 },
      studioEdits: auto(),
    });
    expect(plan.seams).toEqual([]);
  });

  test("planSeams reports the composition clock after Scene Blocks", () => {
    const seams = planSeams({
      segments: [{ sourceStartSec: 0, sourceEndSec: 30, editedStartSec: 0 }],
      editedDurationSec: 30,
      layoutBoundaries: [{ editedSec: 10, sourceSec: 10 }],
      transitions: { auto: { enabled: false, type: "flash-black" }, seams: [] },
      sceneBlockAnchorsSec: [4],
      brollRanges: [],
      toCompositionSec: (sec) => sec + 2,
    });
    expect(seams[0]).toMatchObject({ sourceMs: 10000, editedSec: 10, compositionSec: 12, blockedBy: null });
  });
});

describe("picture effect layers", () => {
  const layers = (plan: ReturnType<typeof build>) => plan.targets[0]!.visualLayers;
  const pictureLayers = (plan: ReturnType<typeof build>) =>
    layers(plan).filter((layer) => layer.kind === "picture_effects" || layer.kind === "picture_covers");

  test("a plan with no effect has no picture layer", () => {
    expect(pictureLayers(build())).toEqual([]);
    expect(pictureLayers(build({ studioEdits: { transitions: { auto: { enabled: true, type: "wink" }, seams: [] } }, window: { startSec: 10, endSec: 12 } }))).toEqual([]);
  });

  test("transition windows are centred on the seam on the composition clock", () => {
    const plan = build({ studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(35000, "slide-left", 1)] } } });
    const [layer] = pictureLayers(plan);
    expect(layer).toMatchObject({ kind: "picture_effects", zIndex: 26, id: "layer:picture-effects:vertical" });
    expect(layer!.kind === "picture_effects" && layer!.windows).toEqual([
      { effect: "slide-left", role: "transition", startSec: 24.5, endSec: 25.5, pStart: 0, pEnd: 1, durationSec: 1 },
    ]);
    expect(layer!.activeRange).toEqual({ startSec: 24.5, endSec: 25.5 });
    // Shifted by a Scene Block inserted earlier.
    const shifted = build({
      studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(35000, "slide-left", 1)] } },
      sceneBlocks: [colorScene("a1000000-0000-4000-8000-000000000001", 15, 3)],
    });
    expect((pictureLayers(shifted)[0] as { windows: { startSec: number; endSec: number }[] }).windows[0]).toMatchObject({
      startSec: 27.5,
      endSec: 28.5,
    });
  });

  test("an animation block spanning a Scene Block is sliced with continuous progress", () => {
    const block = { id: "b1000000-0000-4000-8000-000000000001", type: "zoom-in", startSec: 4, endSec: 8, auto: false };
    const plan = build({
      studioEdits: { animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block] } },
      sceneBlocks: [colorScene("a1000000-0000-4000-8000-000000000001", 6, 2)],
    });
    const [layer] = pictureLayers(plan) as { windows: Record<string, unknown>[] }[];
    expect(layer!.windows).toEqual([
      { effect: "zoom-in", role: "animation", startSec: 4, endSec: 6, pStart: 0, pEnd: 0.5, durationSec: 4 },
      { effect: "zoom-in", role: "animation", startSec: 8, endSec: 10, pStart: 0.5, pEnd: 1, durationSec: 4 },
    ]);
    // Without the Scene Block it is one window.
    const plain = build({ studioEdits: { animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block] } } });
    expect((pictureLayers(plain)[0] as { windows: unknown[] }).windows).toHaveLength(1);
  });

  test("adjacent seams each get their own window", () => {
    const plan = build({
      studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink", 1), record(35000, "flash-white", 1)] } },
    });
    const [layer] = pictureLayers(plan) as { windows: Record<string, unknown>[] }[];
    expect(layer!.windows).toEqual([
      { effect: "wink", role: "transition", startSec: 9.5, endSec: 10.5, pStart: 0, pEnd: 1, durationSec: 1 },
      { effect: "flash-white", role: "transition", startSec: 24.5, endSec: 25.5, pStart: 0, pEnd: 1, durationSec: 1 },
    ]);
  });

  test("a transition and an animation can be active together", () => {
    const block = { id: "b1000000-0000-4000-8000-000000000001", type: "zoom-in", startSec: 24, endSec: 26, auto: false };
    const plan = build({
      studioEdits: {
        transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(35000, "slide-left", 1)] },
        animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block] },
      },
    });
    const [layer] = pictureLayers(plan) as { windows: Record<string, unknown>[] }[];
    expect(layer!.windows).toHaveLength(2);
    expect(layer!.windows).toEqual(expect.arrayContaining([
      { effect: "slide-left", role: "transition", startSec: 24.5, endSec: 25.5, pStart: 0, pEnd: 1, durationSec: 1 },
      { effect: "zoom-in", role: "animation", startSec: 24, endSec: 26, pStart: 0, pEnd: 1, durationSec: 2 },
    ]));
  });

  test("a block is not clipped to a seam", () => {
    const block = { id: "b1000000-0000-4000-8000-000000000001", type: "zoom-out", startSec: 8, endSec: 12, auto: false };
    const plan = build({ studioEdits: { animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block] } } });
    expect(plan.seams[0]!.editedSec).toBe(10);
    expect((pictureLayers(plan)[0] as { windows: { startSec: number; endSec: number }[] }).windows[0]).toMatchObject({ startSec: 8, endSec: 12 });
  });

  test("cover animations go to the top layer, below only the watermark", () => {
    const blocks = [
      { id: "b1000000-0000-4000-8000-000000000001", type: "fade-in", startSec: 0, endSec: 1, auto: false },
      { id: "b1000000-0000-4000-8000-000000000002", type: "punch-in", startSec: 3, endSec: 4, auto: false },
    ];
    const plan = build({
      studioEdits: {
        animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks },
        transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] },
      },
      target: { ...VERTICAL, outputTreatment: { resolution: "1080p", watermark: true } },
    });
    const all = layers(plan);
    expect(all.map((layer) => layer.kind)).toEqual(["picture_effects", "picture_covers", "output-treatment"]);
    expect(all.map((layer) => layer.zIndex)).toEqual([26, 60, 70]);
    const effects = all[0] as { windows: { effect: string; role: string }[] };
    expect(effects.windows.map((window) => [window.role, window.effect])).toEqual([
      ["animation", "punch-in"],
      ["transition", "flash-black"],
      ["transition", "flash-black"],
    ]);
    const covers = all[1] as { windows: { effect: string }[] };
    expect(covers.windows.map((window) => window.effect)).toEqual(["fade-in"]);
    // z order never decreases, which the FFmpeg adapter asserts.
    expect(all.every((layer, index) => index === 0 || layer.zIndex >= all[index - 1]!.zIndex)).toBe(true);
  });
});

describe("input fingerprint", () => {
  const fingerprint = (studioEdits: Record<string, unknown> = {}) => build({ studioEdits }).inputFingerprint;
  const block = { id: "b1000000-0000-4000-8000-000000000001", type: "zoom-in", startSec: 1, endSec: 2, auto: false };

  test("default transitions and animations leave the fingerprint alone", () => {
    const reference = fingerprint();
    expect(
      fingerprint({
        transitions: { auto: { enabled: false, type: "flash-black" }, seams: [] },
        animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] },
      }),
    ).toBe(reference);
  });

  test("it changes with each new field", () => {
    const reference = fingerprint();
    const changes: Record<string, unknown>[] = [
      { transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] } },
      { transitions: { auto: { enabled: false, type: "wink" }, seams: [] } },
      { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink")] } },
      { animations: { autoZoom: { enabled: true, style: "slow-push" }, blocks: [] } },
      { animations: { autoZoom: { enabled: false, style: "punch-in" }, blocks: [] } },
      { animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [block] } },
    ];
    const prints = changes.map(fingerprint);
    for (const print of prints) expect(print).not.toBe(reference);
    expect(new Set(prints).size).toBe(prints.length);
    // And each part of a record or block.
    const base = { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink")] } };
    const edited = [
      { transitions: { auto: base.transitions.auto, seams: [record(20001, "wink")] } },
      { transitions: { auto: base.transitions.auto, seams: [record(20000, "stretch")] } },
      { transitions: { auto: base.transitions.auto, seams: [record(20000, "wink", 0.7)] } },
    ];
    for (const change of edited) expect(fingerprint(change)).not.toBe(fingerprint(base));
    const blockEdits = [{ ...block, type: "zoom-out" }, { ...block, endSec: 3 }, { ...block, auto: true }];
    const withBlock = (value: unknown) => ({ animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [value] } });
    for (const change of blockEdits) expect(fingerprint(withBlock(change))).not.toBe(fingerprint(withBlock(block)));
  });

  test("the plan fingerprint follows the picture layers", () => {
    const withTransition = build({
      studioEdits: { transitions: { auto: { enabled: false, type: "flash-black" }, seams: [record(20000, "wink")] } },
    });
    const without = build();
    expect(withTransition.fingerprint).not.toBe(without.fingerprint);
  });
});
