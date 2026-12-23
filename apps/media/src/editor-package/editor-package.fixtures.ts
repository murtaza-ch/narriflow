import { type ClipCompositionPlanInput, compositionRenderPlan, everyLayerPlanInput, layoutEvidenceFixture, planClipComposition } from "@narriflow/composition-plan";
import { buildClipCutPlan, DEFAULT_LAYOUT_PREFERENCES, editorDocumentSchema, type FrameRate, studioEditsSchema } from "@narriflow/validators";
import { bindCompositionPlanAudioInputs, type BoundCompositionAudioRenderRequest, type ClipCompositionCommandInput, compileCompositionPlanAudioSchedule, compileCompositionPlanCaptions } from "../composition-ffmpeg-adapter";
import type { WorkerMediaInspection } from "../worker-process";
import { buildEditorPackageManifest, type EditorPackageAudio, sourceWindow } from "./manifest";

export const TARGET = "vertical";
const SOURCE = { identity: "source:package", kind: "video" as const, width: 1920, height: 1080 };

/** One clip of 9:16 from a planned document, as the package reads it. */
function packageFixture(input: { planInput: ClipCompositionPlanInput; frameRate: FrameRate; title: string; sourceDurationSec: number; audio: EditorPackageAudio }) {
  const planned = planClipComposition(input.planInput);
  if (planned.status === "invalid") throw new Error(planned.error.code);
  const plan = compositionRenderPlan(planned.plan);
  const { document } = input.planInput;
  const { frameRate } = input;
  const fps = frameRate.numerator / frameRate.denominator;
  const cutPlan = buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec });
  const captionAss = compileCompositionPlanCaptions(plan, TARGET, new Map(), undefined, fps).ass;
  const source = sourceWindow({ clipStartSec: document.clipStartSec, clipEndSec: document.clipEndSec, sourceDurationSec: input.sourceDurationSec, source: plan.source, frameRate });
  const manifest = buildEditorPackageManifest({ plan, targetId: TARGET, title: input.title, cutPlan, frameRate, frames: Math.round(plan.editedDurationSec * fps), source, audio: input.audio, captionAss });
  return { plan, cutPlan, frameRate, captionAss, source, manifest, target: plan.targets[0]! };
}

/** A clip that draws every layer kind, with a text scene and an image scene inserted, at 30 frames a second. */
export const everyLayer = () => packageFixture({
  planInput: everyLayerPlanInput("1080p", { watermark: false }), frameRate: { numerator: 30, denominator: 1 }, title: "Every layer", sourceDurationSec: 100,
  audio: { source: true, dialogue: true, music: true, soundEffects: true },
});

function documentInput(edits: { captions?: boolean; studio?: unknown }, ranges: { start: number; end: number; deleted?: { startSec: number; endSec: number }[] }, scenes: Parameters<typeof layoutEvidenceFixture>[0]["scenes"]): ClipCompositionPlanInput {
  const words = ["Cut", "clip"].map((word, index) => ({ word, startSec: ranges.start + index, endSec: ranges.start + index + 0.9, confidence: 1 }));
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: ranges.start, clipEndSec: ranges.end, brollUrl: null, deletedRanges: ranges.deleted ?? [], sceneBlocks: [], captionPreset: { visible: edits.captions === true },
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: ranges.start, endSec: ranges.end, text: "Cut clip", confidence: 1, words }],
    studioEdits: studioEditsSchema.parse(edits.studio ?? {}),
  });
  return {
    document, captionLanguage: "en", source: SOURCE, evidence: { layout: layoutEvidenceFixture({ sourceIdentity: SOURCE.identity, document, source: SOURCE, scenes }) },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: TARGET, aspectRatio: "9:16", width: 1080, height: 1920, outputTreatment: { resolution: "1080p", watermark: false } }],
  };
}

/** 29.97 frames a second: a crop that follows a face, a cut inside a split scene, then a still crop; captions. */
export const cutClip = () => packageFixture({
  planInput: documentInput({ captions: true, studio: {
    layout: { preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: (["fill", "split", "fill"] as const).map((layout, index) => ({ id: `scene-${index}`, layout, aspectRatio: "9:16", startSec: index * 2, endSec: index * 2 + 2 })) },
    textLayers: [{ id: "title", role: "title", text: "Q&A: \"why?\" <now>", startSec: 0, endSec: 3, positionY: 12 }],
  } }, { start: 40, end: 47, deleted: [{ startSec: 43, endSec: 44 }] }, [
    { startSec: 40, endSec: 42, subjects: [{ cx: 0.3, track: [{ timeSec: 40.5, cx: 0.3, cy: 0.4 }, { timeSec: 41.5, cx: 0.6, cy: 0.4 }] }] },
    { startSec: 42, endSec: 45, subjects: [{ cx: 0.25 }, { cx: 0.75 }] },
    { startSec: 45, endSec: 47, subjects: [{ cx: 0.5 }] },
  ]),
  frameRate: { numerator: 30_000, denominator: 1001 }, title: "Q&A: \"why?\" / कैसे", sourceDurationSec: 60, audio: { source: true, dialogue: true, music: false, soundEffects: false },
});

/** The smallest package: a silent clip at the start of its source with nothing over it. */
export const plainClip = () => packageFixture({
  planInput: documentInput({}, { start: 0, end: 4 }, undefined), frameRate: { numerator: 25, denominator: 1 }, title: "", sourceDurationSec: 4,
  audio: { source: false, dialogue: false, music: false, soundEffects: false },
});

/** The export's own command input for `cutClip`, with a voice, two music blocks and two sound effects. */
export function cutClipVideo(paths: { source: string; subtitles: string; text: string }) {
  const clip = cutClip();
  const { plan } = clip;
  const source: WorkerMediaInspection = { durationSec: 60, width: 1920, height: 1080, hasVideo: true, hasAudio: true, hasVisualStream: true, fps: 30_000 / 1001 };
  const audio: BoundCompositionAudioRenderRequest = {
    ...bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {}),
    music: [0, 3].map((startSec, index) => ({
      id: `music-${index}`, sourceRef: `music:${index}`, activeRange: { startSec, endSec: startSec + 3 }, gain: 0.5, sourceStartSec: 0, sourceDurationSec: 5, loop: true as const,
      fades: { fadeIn: { startSec, endSec: startSec + 0.5 }, fadeOut: { startSec: startSec + 3, endSec: startSec + 3 } },
      ducking: { enabled: true, windows: [{ startSec: 1, endSec: 2 }], duckedGainFraction: 0.3, attackSec: 0.1, releaseSec: 0.2 }, path: `/assets/music-${index}.mp3`,
    })),
    soundEffects: [2, 4.5].map((startSec, index) => ({ id: `effect-${index}`, sourceRef: `effect:${index}`, activeRange: { startSec, endSec: startSec + 1 }, gain: 0.6, path: `/assets/effect-${index}.wav` })),
  };
  const video: Omit<ClipCompositionCommandInput, "outputPath" | "audioEncoder"> = {
    sourcePath: paths.source, startSec: 40, endSec: 47, source, plan, targetId: TARGET, audio, encoder: { preset: "medium", crf: "18" }, cutPlan: clip.cutPlan,
    assets: { subtitlePath: paths.subtitles, textAssPath: paths.text, captionFontsDirectory: "/fonts" },
  };
  return { ...clip, video };
}
