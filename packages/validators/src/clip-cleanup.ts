import { z } from "zod";
import type { SourceRange } from "./edit-ranges";

// Pause Range storage (Source Audio `pauseRanges`) and the editor's cut
// limit. Cleanup itself is speech cleanup (`speech-cleanup-proposal.ts`).

/** 180 minutes of speech measures about 3,000 Pause Ranges. A source over
 *  this cap stores none, which turns pause removal off for it. */
export const PAUSE_RANGES_MAX_INTERVALS = 8_000;

const CENTISECONDS = 100;

/** Pause Ranges of a Source Audio as whole-centisecond run lengths:
 *  `[gap, length, gap, length, ...]`, each gap measured from the previous
 *  range's end (the first from 0). Compact enough for a three-hour source
 *  inside the media executor's 60 KB facts limit. */
export const encodedPauseRangesSchema = z
  .array(z.number().int().nonnegative().max(24 * 3600 * CENTISECONDS))
  .max(PAUSE_RANGES_MAX_INTERVALS * 2)
  .refine((values) => values.length % 2 === 0, "Pause Ranges come in gap/length pairs");
export type EncodedPauseRanges = z.infer<typeof encodedPauseRangesSchema>;

/** Encodes sorted Pause Ranges, shrinking each to whole centiseconds so a
 *  range never grows. Returns null past PAUSE_RANGES_MAX_INTERVALS. */
export function encodePauseRanges(ranges: readonly SourceRange[]): EncodedPauseRanges | null {
  const encoded: number[] = [];
  let cursor = 0;
  for (const range of [...ranges].sort((a, b) => a.startSec - b.startSec)) {
    const start = Math.max(cursor, Math.ceil(Math.max(0, range.startSec) * CENTISECONDS - 1e-6));
    const end = Math.floor(range.endSec * CENTISECONDS + 1e-6);
    if (end <= start) continue;
    encoded.push(start - cursor, end - start);
    cursor = end;
  }
  return encoded.length / 2 > PAUSE_RANGES_MAX_INTERVALS ? null : encoded;
}

export function decodePauseRanges(encoded: EncodedPauseRanges): SourceRange[] {
  const ranges: SourceRange[] = [];
  let cursor = 0;
  for (let i = 0; i + 1 < encoded.length; i += 2) {
    const startSec = cursor + encoded[i]!;
    cursor = startSec + encoded[i + 1]!;
    ranges.push({ startSec: startSec / CENTISECONDS, endSec: cursor / CENTISECONDS });
  }
  return ranges;
}

/** The editor holds at most this many cuts per clip (`deletedRangesSchema`). */
export const EDITOR_MAX_CUTS = 500;
