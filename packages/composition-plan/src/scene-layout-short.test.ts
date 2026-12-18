import { describe, expect, test } from "bun:test";
import { captionPresetSchema, type ClipAspectRatio, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { type CompositionCaptionVisualLayer, planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";

/**
 * The short-layout rule (ADR 0027): an automatic departure from the layout on screen that returns to it in under
 * `SCENE_LAYOUT_MIN_AUTO_SEC` of edited time does not happen. The plan applies it once, so Studio preview, export and
 * the captions that follow the layout all see the layout each scene shows.
 */

const SOURCE = { identity: "source:short-layout", kind: "video" as const, width: 1920, height: 1080 };
type Subject = { cx: number; cy?: number; h?: number; id?: string };
const TWO: readonly Subject[] = [{ cx: 0.25 }, { cx: 0.75 }];
const ONE: readonly Subject[] = [{ cx: 0.5 }];
const NONE: readonly Subject[] = [];
/** A missed streamer cam: a small face low in a corner ranks [fit, fill]. */
const CORNER: readonly Subject[] = [{ cx: 0.12, cy: 0.73, h: 0.15 }];

type Scene = { startSec: number; endSec: number; subjects: readonly Subject[]; facecam?: boolean };
type Pin = { startSec: number; endSec: number; layout: string };
type Word = { word: string; startSec: number; endSec: number; confidence: number };
type Range = { startSec: number; endSec: number };

const TARGETS: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "16:9": { width: 1920, height: 1080 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

function document(
  input: {
    readonly pins?: readonly Pin[];
    readonly words?: readonly Word[];
    readonly clipEndSec?: number;
    readonly cuts?: readonly Range[];
  } = {},
) {
  const words = input.words ?? [];
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: input.clipEndSec ?? 5,
    captionPreset: captionPresetSchema.parse({ textTransform: "none", wordsPerCue: 3 }),
    transcriptSlice: words.length
      ? [{
          index: 0, speaker: 0, speakerLabel: "A", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec,
          text: words.map((word) => word.word).join(" "), confidence: 1, words: [...words],
        }]
      : [],
    studioEdits: studioEditsSchema.parse(
      input.pins ? { layout: { scenes: input.pins.map((pin, index) => ({ id: `pin-${index}`, aspectRatio: "9:16", ...pin })) } } : {},
    ),
    brollUrl: null,
    deletedRanges: [...(input.cuts ?? [])],
  });
}

function plan(
  scenes: readonly Scene[],
  doc = document({ clipEndSec: scenes.at(-1)!.endSec }),
  options: {
    readonly aspect?: ClipAspectRatio;
    readonly range?: Range;
    /** A streamer camera over moving content: flagged scenes rank Gameplay. */
    readonly facecam?: { x: number; y: number; w: number; h: number };
  } = {},
) {
  const aspect = options.aspect ?? "9:16";
  const result = planClipComposition({
    document: doc,
    captionLanguage: "en",
    source: SOURCE,
    evidence: {
      layout: layoutEvidenceFixture({
        sourceIdentity: SOURCE.identity,
        document: doc,
        scenes,
        ...(options.range ? { range: options.range } : {}),
        ...(options.facecam ? { facecam: options.facecam, contentMotion: "moving" as const } : {}),
      }),
    },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "target", aspectRatio: aspect, ...TARGETS[aspect] }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!;
}

const kinds = (...args: Parameters<typeof plan>) => plan(...args).scenes.map((scene) => scene.layout.kind);

/** Scenes back to back from 0 s, each `[subjects, seconds]`. */
function timeline(...parts: readonly (readonly [readonly Subject[], number])[]): Scene[] {
  let startSec = 0;
  return parts.map(([subjects, seconds]) => {
    const scene = { startSec, endSec: Math.round((startSec + seconds) * 1e6) / 1e6, subjects };
    startSec = scene.endSec;
    return scene;
  });
}

/** `count` scenes of `seconds` each. */
const repeat = (subjects: readonly Subject[], seconds: number, count: number) =>
  Array.from({ length: count }, () => [subjects, seconds] as const);

describe("a short automatic departure", () => {
  test("that returns to the layout on screen in under a second does not happen", () => {
    // Fill, 0.5 s with no face (empty ranks [fit, fill]), Fill: no Fit flash.
    expect(kinds(timeline([ONE, 2], [NONE, 0.5], [ONE, 2.5]))).toEqual(["fill", "fill", "fill"]);
  });

  test("happens when a scene in it cannot keep the layout on screen", () => {
    // A one-subject scene ranks [fill, fit]: it never keeps Split.
    expect(kinds(timeline([TWO, 2], [ONE, 0.5], [TWO, 2.5]))).toEqual(["split", "fill", "split"]);
  });

  test("of one second or more happens", () => {
    expect(kinds(timeline([ONE, 2], [NONE, 1], [ONE, 2]))).toEqual(["fill", "fit", "fill"]);
  });

  test("first in the clip has no layout on screen and shows its own", () => {
    expect(kinds(timeline([NONE, 0.5], [ONE, 4.5]))).toEqual(["fit", "fill"]);
  });

  test("counts the whole stretch until the return, not each scene", () => {
    // Two different departures of 0.5 s make a 1.0 s stretch: both show.
    expect(kinds(timeline([ONE, 2], [TWO, 0.5], [NONE, 0.5], [ONE, 2]))).toEqual(["fill", "split", "fit", "fill"]);
    expect(kinds(timeline([ONE, 2], [TWO, 0.4], [NONE, 0.4], [ONE, 2.2]))).toEqual(["fill", "fill", "fill", "fill"]);
  });

  test("without a return is never held, however short each scene", () => {
    // One face, then 0.9 s two-shots to the end: the two people show at once, not after 8 s.
    expect(kinds(timeline([ONE, 2], ...repeat(TWO, 0.9, 9)))).toEqual(["fill", ...Array(9).fill("split")]);
    expect(kinds(timeline([NONE, 2], ...repeat(ONE, 0.9, 9)))).toEqual(["fit", ...Array(9).fill("fill")]);
  });

  test("of several short scenes is held only while the stretch is under a second", () => {
    expect(kinds(timeline([ONE, 2], [NONE, 0.3], [NONE, 0.3], [ONE, 2]))).toEqual(["fill", "fill", "fill", "fill"]);
    expect(kinds(timeline([ONE, 2], [NONE, 0.9], [NONE, 0.9], [ONE, 2]))).toEqual(["fill", "fit", "fit", "fill"]);
  });

  test("returns at the first scene of the layout on screen, so a middle return never shows the departure", () => {
    expect(kinds(timeline([ONE, 2], [NONE, 0.5], [ONE, 0.5], [NONE, 0.5], [ONE, 2]))).toEqual(
      Array(5).fill("fill"),
    );
  });

  test("is held all or nothing", () => {
    // The one-subject scene cannot keep Split, so the stretch is not held: it shows Fill. The two-shot after it then
    // departs from Fill with no return to Fill before the clip ends, so it shows its own Split.
    expect(kinds(timeline([TWO, 2], [ONE, 0.4], [TWO, 0.4], [TWO, 2]))).toEqual(["split", "fill", "split", "split"]);
  });
});

describe("source shapes", () => {
  test("hiKart: two short faceless shots between Fills stay Fill", () => {
    expect(kinds(timeline([ONE, 2], [NONE, 0.86], [ONE, 0.56], [NONE, 0.7], [ONE, 2]))).toEqual(Array(5).fill("fill"));
  });

  test("ptMem: a short faceless shot stays Fill, a long one at the end shows Fit", () => {
    expect(kinds(timeline([ONE, 2], [NONE, 0.72], [ONE, 0.96], [NONE, 3]))).toEqual(["fill", "fill", "fill", "fit"]);
  });
});

describe("edges", () => {
  test("a short scene at the end shows its own layout", () => {
    expect(kinds(timeline([ONE, 4.5], [NONE, 0.5]))).toEqual(["fill", "fit"]);
  });

  test("a gap is never the layout on screen", () => {
    // The analysis starts at 1 s: the head is a gap, Fill by placeholder, and the short scene after it is first.
    const scenes = [
      { startSec: 1, endSec: 1.5, subjects: NONE },
      { startSec: 1.5, endSec: 5, subjects: ONE },
    ];
    expect(kinds(scenes, document(), { range: { startSec: 1, endSec: 5 } })).toEqual(["fill", "fit", "fill"]);
  });

  test("a gap is never a return", () => {
    // The analysis ends at 4 s: the tail is a gap, Fill by placeholder.
    const scenes = timeline([ONE, 3.5], [NONE, 0.5]);
    expect(kinds(scenes, document(), { range: { startSec: 0, endSec: 4 } })).toEqual(["fill", "fit", "fill"]);
  });
});

describe("timing", () => {
  test("is edited time: a scene a cut makes short is held", () => {
    const scenes = timeline([ONE, 2], [NONE, 1.5], [ONE, 2.5]);
    expect(kinds(scenes)).toEqual(["fill", "fit", "fill"]);
    expect(kinds(scenes, document({ clipEndSec: 6, cuts: [{ startSec: 2.5, endSec: 3.5 }] }))).toEqual([
      "fill",
      "fill",
      "fill",
    ]);
  });

  test("a 30-frame shot at 30 fps is one second, a 29-frame shot is shorter", () => {
    // 58/30 to 88/30 computes as 0.9999999999999998 s.
    const at = (frame: number) => frame / 30;
    const shot = (frames: number) => [
      { startSec: 0, endSec: at(58), subjects: ONE },
      { startSec: at(58), endSec: at(58 + frames), subjects: NONE },
      { startSec: at(58 + frames), endSec: 5, subjects: ONE },
    ];
    const thirty = plan(shot(30));
    expect(thirty.scenes[1]!.endSec - thirty.scenes[1]!.startSec).toBeLessThan(1);
    expect(thirty.scenes.map((scene) => scene.layout.kind)).toEqual(["fill", "fit", "fill"]);
    expect(kinds(shot(29))).toEqual(["fill", "fill", "fill"]);
  });
});

describe("ratios", () => {
  for (const aspect of ["1:1", "16:9"] as const) {
    test(`a short faceless shot between Fills stays Fill at ${aspect}`, () => {
      expect(kinds(timeline([ONE, 2], [NONE, 0.5], [ONE, 2.5]), undefined, { aspect })).toEqual([
        "fill",
        "fill",
        "fill",
      ]);
    });
  }
});

describe("a held two-subject scene", () => {
  test("shown as Fill frames its primary subject", () => {
    const target = plan(timeline([ONE, 2], [[{ cx: 0.25, h: 0.2 }, { cx: 0.75, h: 0.3 }], 0.5], [ONE, 2.5]));
    expect(target.scenes.map((scene) => scene.layout.kind)).toEqual(["fill", "fill", "fill"]);
    const tiles = target.scenes[1]!.layers.flatMap((layer) => (layer.kind === "source-video" ? [layer.tile] : []));
    // The larger face is the primary when nobody speaks.
    expect(tiles.map((tile) => tile?.subjectId)).toEqual(["scene:1:subject:1"]);
  });
});

describe("a two-person scene between Gameplay scenes", () => {
  const facecam = { x: 0.75, y: 0.7, w: 0.2, h: 0.25 };
  const cam = (startSec: number, endSec: number): Scene => ({ startSec, endSec, subjects: [{ cx: 0.85, cy: 0.82, h: 0.12 }], facecam: true });

  test("under a second shows its own choice: the two row does not list Gameplay", () => {
    const scenes = [cam(0, 2), { startSec: 2, endSec: 2.5, subjects: TWO }, cam(2.5, 5)];
    expect(kinds(scenes, undefined, { facecam })).toEqual(["gameplay", "split", "gameplay"]);
  });
});

describe("a corner scene", () => {
  test("short between two Fills is held at Fill: its row lists Fill", () => {
    expect(kinds(timeline([ONE, 2], [CORNER, 0.5], [ONE, 2.5]))).toEqual(["fill", "fill", "fill"]);
  });

  test("of a second or more between two Fills shows Fit", () => {
    expect(kinds(timeline([ONE, 2], [CORNER, 1.5], [ONE, 2]))).toEqual(["fill", "fit", "fill"]);
  });

  test("holds Fit across a short centred face", () => {
    expect(kinds(timeline([CORNER, 2], [ONE, 0.5], [CORNER, 2.5]))).toEqual(["fit", "fit", "fit"]);
  });

  test("short between two Splits shows Fit: its row does not list Split", () => {
    expect(kinds(timeline([TWO, 2], [CORNER, 0.5], [TWO, 2.5]))).toEqual(["split", "fit", "split"]);
  });

  test("pinned to Fill keeps its pin", () => {
    const scenes = timeline([CORNER, 2], [ONE, 3]);
    const doc = document({ clipEndSec: 5, pins: [{ startSec: 0, endSec: 2, layout: "fill" }] });
    expect(kinds(scenes, doc)).toEqual(["fill", "fill"]);
    expect(kinds(scenes)).toEqual(["fit", "fill"]);
  });
});

describe("pinned layouts", () => {
  test("a short pinned scene keeps its pin", () => {
    const scenes = timeline([ONE, 2], [NONE, 0.5], [ONE, 2.5]);
    const pinned = plan(scenes, document({ pins: [{ startSec: 2, endSec: 2.5, layout: "fit" }] })).scenes;
    expect(pinned.map((scene) => [scene.layout.kind, scene.layout.source])).toEqual([
      ["fill", "ai"],
      ["fit", "manual"],
      ["fill", "ai"],
    ]);
  });

  test("a pinned scene is the layout on screen", () => {
    const scenes = timeline([NONE, 2], [NONE, 0.5], [ONE, 2.5]);
    expect(kinds(scenes)).toEqual(["fit", "fit", "fill"]);
    expect(kinds(scenes, document({ pins: [{ startSec: 0, endSec: 2, layout: "fill" }] }))).toEqual([
      "fill",
      "fill",
      "fill",
    ]);
  });

  test("a pinned scene is a return", () => {
    const scenes = timeline([ONE, 2], [NONE, 0.5], [NONE, 2.5]);
    expect(kinds(scenes)).toEqual(["fill", "fit", "fit"]);
    expect(kinds(scenes, document({ pins: [{ startSec: 2.5, endSec: 5, layout: "fill" }] }))).toEqual([
      "fill",
      "fill",
      "fill",
    ]);
  });

  test("a pin of another layout inside the stretch blocks the hold", () => {
    const scenes = timeline([ONE, 2], [NONE, 0.3], [NONE, 0.3], [ONE, 2.4]);
    expect(kinds(scenes)).toEqual(["fill", "fill", "fill", "fill"]);
    expect(kinds(scenes, document({ pins: [{ startSec: 2.3, endSec: 2.6, layout: "fit" }] }))).toEqual([
      "fill",
      "fit",
      "fit",
      "fill",
    ]);
  });
});

describe("captions that follow the layout", () => {
  const ms = (sec: number) => Math.round(sec * 1000) / 1000;
  // "one two three" runs 1.6–2.7 s, across the short scene at 2–2.5 s.
  const WORDS: Word[] = ["one", "two", "three"].map((word, index) => ({
    word, startSec: ms(1.6 + index * 0.4), endSec: ms(1.9 + index * 0.4), confidence: 1,
  }));
  const captions = (scenes: readonly Scene[]) =>
    plan(scenes, document({ words: WORDS })).visualLayers.filter(
      (layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption",
    );

  test("stay where the effective layout puts them, not at a seam the short scene never showed", () => {
    // The 0.5 s two-person scene would choose Split, whose captions sit at the 50% seam; it keeps Fill instead.
    const scenes = [
      { startSec: 0, endSec: 2, subjects: ONE },
      { startSec: 2, endSec: 2.5, subjects: TWO },
      { startSec: 2.5, endSec: 5, subjects: ONE },
    ];
    const layers = captions(scenes);
    const allFill = captions([{ startSec: 0, endSec: 5, subjects: ONE }]);
    expect(layers.map((layer) => [layer.anchor.yPct, layer.activeRange])).toEqual(
      allFill.map((layer) => [layer.anchor.yPct, layer.activeRange]),
    );
    expect(layers.every((layer) => layer.holdUntilSec === undefined)).toBe(true);
  });
});
