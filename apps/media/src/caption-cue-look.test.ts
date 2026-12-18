import { describe, expect, test } from "bun:test";
import { classicLineCueBox } from "@narriflow/caption-scene";
import { type CompositionCaptionVisualLayer, layoutEvidenceFixture, planClipComposition } from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { renderCaptionTrack } from "./caption-ass";

/**
 * A playful classic cue tilts by its look number (`lookIndex`), which every drawn piece of one cue keeps: the burn-in and
 * the cue box the Studio and the emoji layer read turn both pieces of a cue cut at a layout change the same way, and the
 * cut leaves every later cue's tilt as it was.
 */

const CANVAS = { width: 1080, height: 1920 };
const SOURCE = { identity: "source:cue-look", kind: "video" as const, width: 1920, height: 1080 };
// Three cues of two words: "one two" 1.3–1.7, "three four" 2.1–2.5 (across the change at 2.3), "five six" 2.9–3.3.
const WORDS = ["one", "two", "three", "four", "five", "six"].map((word, index) => ({ word, startSec: 1.3 + index * 0.4, endSec: 1.6 + index * 0.4, confidence: 1 }));

function captions(split: boolean): CompositionCaptionVisualLayer[] {
  const pins = [{ startSec: 0, endSec: 2.3, layout: "split" }, { startSec: 2.3, endSec: 5, layout: "fill" }];
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: 5,
    captionPreset: captionPresetSchema.parse({ textTransform: "none", wordsPerCue: 2, animation: "jelly" }),
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "A", startSec: 1.3, endSec: 3.3, text: WORDS.map((word) => word.word).join(" "), confidence: 1, words: WORDS }],
    studioEdits: studioEditsSchema.parse(split ? { layout: { scenes: pins.map((pin, index) => ({ id: `pin-${index}`, aspectRatio: "9:16", ...pin })) } } : {}),
    brollUrl: null,
    deletedRanges: [],
  });
  const scenes = [{ startSec: 0, endSec: 2.3, subjects: [{ cx: 0.25 }, { cx: 0.75 }] }, { startSec: 2.3, endSec: 5, subjects: [{ cx: 0.5 }] }];
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source: SOURCE,
    evidence: { layout: split ? layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, scenes }) : null },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", ...CANVAS }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan.targets[0]!.visualLayers.filter((layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption");
}

const assSec = (time: string) => {
  const [h, m, s] = time.split(":").map(Number);
  return h! * 3600 + m! * 60 + s!;
};

/** The burn-in's tilts (`\frz`) of the events that start inside each layer's window. */
function burnedTilts(layers: readonly CompositionCaptionVisualLayer[]): number[][] {
  const { ass } = renderCaptionTrack({ layers, canvas: CANVAS });
  const events = ass.split("\n").filter((line) => line.startsWith("Dialogue:")).map((line) => ({ start: assSec(line.split(",")[1]!), frz: /\\frz(-?[\d.]+)/.exec(line)?.[1] }));
  return layers.map((layer) => [...new Set(events.filter((event) => event.start >= layer.activeRange.startSec - 0.005 && event.start < layer.activeRange.endSec - 0.005 && event.frz !== undefined).map((event) => Number(event.frz)))]);
}

const boxTilt = (layer: CompositionCaptionVisualLayer) => classicLineCueBox(layer, { widthEm: 4, heightEm: 1.4, px: layer.preset.fontSize }, CANVAS).tiltDeg;

describe("a classic cue cut at a layout change keeps one tilt", () => {
  const cut = captions(true);
  const plain = captions(false);

  test("the plan cuts the middle cue into two pieces", () => {
    expect(cut.map((layer) => layer.words.map((word) => word.text).join(" "))).toEqual(["one two", "three", "three four", "five six"]);
  });

  test("both pieces burn in and box at the cue's tilt", () => {
    const tilts = burnedTilts(cut);
    expect(tilts[1]!.length).toBe(1);
    expect(tilts[2]).toEqual(tilts[1]!);
    expect(tilts[1]).not.toEqual(tilts[0]!);
    expect(boxTilt(cut[2]!)).toBe(boxTilt(cut[1]!));
  });

  test("the cue after the cut keeps the tilt it has without it", () => {
    expect(burnedTilts(cut)[3]).toEqual(burnedTilts(plain)[2]!);
    expect(boxTilt(cut[3]!)).toBe(boxTilt(plain[2]!));
  });
});
