import {
  isClipLayoutEvidenceFailure,
  layoutEvidenceCoverage,
  parseClipLayoutEvidence,
  type ClipLayoutEvidence,
  type ClipLayoutEvidenceOutcome,
  type LayoutEvidenceCoverage,
} from "@narriflow/validators";

/** The source seconds a clip's document currently spans. */
export interface LayoutEvidenceWindow { startSec: number; endSec: number }

const COVERAGE_RANK: Record<LayoutEvidenceCoverage, number> = { none: 0, partial: 1, full: 2 };

/** Measured evidence (never a typed failure) and how well it covers `window`. */
function measuredCoverage(outcome: ClipLayoutEvidenceOutcome | null, window: LayoutEvidenceWindow, sourceIdentity: string | null): number {
  if (!outcome || isClipLayoutEvidenceFailure(outcome)) return 0;
  if (sourceIdentity !== null && outcome.sourceIdentity !== sourceIdentity) return 0;
  return COVERAGE_RANK[layoutEvidenceCoverage(outcome, window)];
}

/**
 * Whether a finished preparation's evidence replaces what the clip stores.
 * Evidence depends only on source, analysed range and engine, so an edit made
 * while the preparation ran never blocks it: it publishes when it covers the
 * clip's live window at least as well as the stored evidence does.
 * - Nothing incoming (null) never clears stored evidence.
 * - A typed failure fills an empty slot or replaces another failure, never measured evidence.
 * - Measured evidence must cover some of the window, and then wins when it covers
 *   it strictly better than the stored evidence of the same source. On an equal
 *   rank it wins only by analysing a strictly wider range of that source, so
 *   re-exporting a trimmed clip never narrows what is stored (a later un-trim
 *   would otherwise find its restored ends unanalysed).
 */
export function shouldPublishLayoutEvidence(options: {
  stored: unknown;
  incoming: ClipLayoutEvidenceOutcome | null;
  window: LayoutEvidenceWindow;
}): boolean {
  const { incoming, window } = options;
  if (!incoming) return false;
  const stored = parseClipLayoutEvidence(options.stored);
  if (isClipLayoutEvidenceFailure(incoming)) return stored === null || isClipLayoutEvidenceFailure(stored);
  const incomingRank = measuredCoverage(incoming, window, null);
  if (incomingRank === 0) return false;
  const storedRank = measuredCoverage(stored, window, incoming.sourceIdentity);
  if (incomingRank !== storedRank) return incomingRank > storedRank;
  // Equal rank: `storedRank > 0` here, so `stored` is measured evidence of the same source.
  const kept = stored as ClipLayoutEvidence;
  return incoming.rangeStartSec <= kept.rangeStartSec && incoming.rangeEndSec >= kept.rangeEndSec &&
    (incoming.rangeStartSec < kept.rangeStartSec || incoming.rangeEndSec > kept.rangeEndSec);
}

/**
 * The evidence an export or render carries: the clip's own (its frozen snapshot
 * for an export) when it fully covers the window for this source, else the
 * preparation's result. Both paths read stored evidence as null when it is
 * absent, malformed or another version.
 */
export function chooseRenderLayoutEvidence(options: {
  clipEvidence: unknown;
  prepared: ClipLayoutEvidenceOutcome | null;
  window: LayoutEvidenceWindow;
  sourceIdentity: string;
}): ClipLayoutEvidenceOutcome | null {
  const clip = parseClipLayoutEvidence(options.clipEvidence);
  if (clip && !isClipLayoutEvidenceFailure(clip) && clip.sourceIdentity === options.sourceIdentity &&
    layoutEvidenceCoverage(clip, options.window) === "full") return clip;
  return options.prepared;
}
