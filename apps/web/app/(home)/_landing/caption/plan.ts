import { type CompositionCaptionVisualLayer, planClipComposition } from "@narriflow/composition-plan";
import {
  type CaptionPreset,
  type ClipAspectRatio,
  captionPresetSchema,
  editorDocumentSchema,
  getCaptionPresetById,
  studioEditsSchema,
} from "@narriflow/validators";
import type { CaptionWord } from "./types";

export type CaptionKind = "scene" | "block" | "classic";

export interface Canvas {
  readonly width: number;
  readonly height: number;
}

/** A phrase as the product's composition plan lays it out for one preset on one canvas. */
export interface PlannedCaption {
  readonly kind: CaptionKind;
  readonly preset: CaptionPreset;
  readonly layers: readonly CompositionCaptionVisualLayer[];
  readonly canvas: Canvas;
}

const RATIOS: readonly [ClipAspectRatio, number][] = [
  ["9:16", 9 / 16],
  ["4:5", 4 / 5],
  ["1:1", 1],
  ["16:9", 16 / 9],
];

/** The catalog ratio nearest the canvas (the plan reads it for safe areas); the canvas keeps its own size. */
function nearestRatio(canvas: Canvas): ClipAspectRatio {
  const ratio = canvas.width / canvas.height;
  let best = RATIOS[0]!;
  for (const candidate of RATIOS) if (Math.abs(Math.log(candidate[1] / ratio)) < Math.abs(Math.log(best[1] / ratio))) best = candidate;
  return best[0];
}

/**
 * The phrase's caption layers from `planClipComposition`, the plan the Studio previews and the worker burns in: a one-utterance
 * clip with the preset (its `positionY` set to `anchorYPct` when given). Cue grouping, case, punctuation, Dynamic roles and
 * Scene cues are all the plan's. Null for an unknown preset or an empty phrase.
 */
export function planProductCaption(presetId: string, words: readonly CaptionWord[], canvas: Canvas, anchorYPct?: number): PlannedCaption | null {
  const named = getCaptionPresetById(presetId);
  if (!named || words.length === 0) return null;
  const timed = words.map((word) => ({
    word: word.text,
    startSec: Math.max(0, word.startMs) / 1000,
    endSec: Math.max(word.startMs, word.endMs) / 1000,
    confidence: 1,
  }));
  const last = timed.at(-1)!;
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: last.endSec + 1,
    captionPreset: captionPresetSchema.parse(anchorYPct === undefined ? named.preset : { ...named.preset, positionY: anchorYPct }),
    transcriptSlice: [
      {
        index: 0,
        speaker: 0,
        speakerLabel: "Speaker 1",
        startSec: timed[0]!.startSec,
        endSec: last.endSec,
        confidence: 1,
        text: timed.map((word) => word.word).join(" "),
        words: timed,
      },
    ],
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
    brollUrl: null,
    deletedRanges: [],
  });
  const result = planClipComposition({
    document,
    captionLanguage: "en",
    source: { identity: "landing:caption", kind: "video", width: 1920, height: 1080 },
    evidence: { automaticLayout: { state: "missing" } },
    assets: { backgroundImage: { state: "missing" }, music: {} },
    capabilities: { automaticSpeakerLayout: false, automaticSpeakerEngineVersion: "shot-layout-v1" },
    targets: [{ id: "landing", aspectRatio: nearestRatio(canvas), width: canvas.width, height: canvas.height }],
  });
  if (result.status === "invalid") return null;
  const layers = result.plan.targets[0]!.visualLayers.filter(
    (layer): layer is CompositionCaptionVisualLayer => layer.kind === "caption" && layer.words.length > 0,
  );
  if (layers.length === 0) return null;
  const preset = layers[0]!.preset;
  const kind: CaptionKind = preset.scene && layers.every((layer) => layer.scene) ? "scene" : preset.dynamic ? "block" : "classic";
  return { kind, preset, layers, canvas };
}

/**
 * The still a paused or reduced-motion visitor sees, seconds, by the rule the preset cards use. A Scene Style: three
 * quarters through the first hero word (`captionSceneStillMs`; some templates clear before the cue ends). Dynamic and
 * Classic: just before the first cue ends, every word spoken and settled.
 */
export function plannedStillSec(planned: PlannedCaption): number {
  const { layers } = planned;
  if (planned.kind === "scene") {
    const cue = layers.find((layer) => layer.scene!.roles.includes("hero")) ?? layers[0]!;
    const at = Math.max(0, cue.scene!.roles.indexOf("hero"));
    const word = cue.words[at]!;
    return word.startSec + (word.endSec - word.startSec) * 0.75;
  }
  const cue = planned.kind === "block" ? (layers.find((layer) => layer.block?.roles.includes("hero")) ?? layers[0]!) : layers[0]!;
  return Math.max(cue.words.at(-1)!.startSec, cue.activeRange.endSec - 0.05);
}
