import { resolveClipRenderTiming, type EditorDocument } from "@narriflow/validators";
import { computeClipPreviewWindow, type ClipPreviewWindow } from "./clip-preparation-policy";

/**
 * Windows of a Clip Preparation, in whole milliseconds.
 *
 * A preparation is cut over one padded source window. A document needs the
 * effective window the render renders (`preparationNeed`). The preparation
 * serves every document whose need it strictly contains (`preparationContains`):
 * only ms quantization is allowed, never the 50 ms layout-evidence tolerance,
 * because a proxy frame must exist for every source instant the Studio seeks.
 */
export interface MsWindow { startMs: number; endMs: number }

export type PreparationNeedDocument = Pick<EditorDocument, "transcriptSlice" | "clipStartSec" | "clipEndSec">;

const toMs = (sec: number) => Math.round(sec * 1000);

/** The effective source window a document renders, which sentence expansion moves past the raw trim. */
export function preparationNeed(document: PreparationNeedDocument, llmModel: string): MsWindow {
  const timing = resolveClipRenderTiming({ llmModel, utterances: document.transcriptSlice, startSec: document.clipStartSec, endSec: document.clipEndSec });
  return { startMs: toMs(timing.startSec), endMs: toMs(timing.endSec) };
}

/**
 * The padded window to prepare for a need: `computeClipPreviewWindow` in ms. It
 * is widened to the need itself, so it contains it even where a rounding of the
 * 3-decimal window and of the need could disagree by 1 ms at a clamp.
 */
export function preparationWindow(need: MsWindow, probeDurationSec: number | null): MsWindow {
  const padded = computeClipPreviewWindow(need.startMs / 1000, need.endMs / 1000, probeDurationSec);
  return { startMs: Math.min(toMs(padded.startSec), need.startMs), endMs: Math.max(toMs(padded.endSec), need.endMs) };
}

/** Strict containment: the one rule for adoption, preview publication and the editor's retain decision. */
export const preparationContains = (window: MsWindow, need: MsWindow): boolean => window.startMs <= need.startMs && window.endMs >= need.endMs;

/** The playable interval of the proxy a Clip currently stores. */
export function storedProxyWindow(preview: { startSec: number; durationSec: number }): MsWindow {
  return { startMs: toMs(preview.startSec), endMs: toMs(preview.startSec + preview.durationSec) };
}

/** The same window in seconds, as the proxy and the evidence manifest carry it. */
export function previewWindowOf(window: MsWindow): ClipPreviewWindow {
  const startSec = Number((window.startMs / 1000).toFixed(3)), endSec = Number((window.endMs / 1000).toFixed(3));
  return { startSec, endSec, durationSec: Number((endSec - startSec).toFixed(3)) };
}

/** The caption highlight colour an audiogram proxy bakes in; a source with video bakes in no document value. */
export const preparationAudiogramColor = (document: Pick<EditorDocument, "captionPreset">, probe: { video: unknown | null }): string | null =>
  probe.video === null ? document.captionPreset.highlightColor : null;
