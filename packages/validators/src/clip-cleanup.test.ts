import { describe, expect, test } from "bun:test";

import {
  decodePauseRanges,
  encodedPauseRangesSchema,
  encodePauseRanges,
  PAUSE_RANGES_MAX_INTERVALS,
} from "./clip-cleanup";

describe("Pause Range encoding", () => {
  test("round-trips as centisecond gap/length pairs", () => {
    const ranges = [{ startSec: 1.5, endSec: 2.25 }, { startSec: 4, endSec: 7.1 }];
    const encoded = encodePauseRanges(ranges)!;
    expect(encoded).toEqual([150, 75, 175, 310]);
    expect(encodedPauseRangesSchema.parse(encoded)).toEqual(encoded);
    expect(decodePauseRanges(encoded)).toEqual(ranges);
  });

  test("shrinks to whole centiseconds so a range never grows", () => {
    expect(decodePauseRanges(encodePauseRanges([{ startSec: 1.234, endSec: 2.346 }])!)).toEqual([{ startSec: 1.24, endSec: 2.34 }]);
    expect(encodePauseRanges([{ startSec: 1.231, endSec: 1.239 }])).toEqual([]);
  });

  test("a negative first start clamps to zero", () => {
    expect(decodePauseRanges(encodePauseRanges([{ startSec: -0.02, endSec: 0.5 }])!)).toEqual([{ startSec: 0, endSec: 0.5 }]);
  });

  test("too many intervals stores none", () => {
    const many = Array.from({ length: PAUSE_RANGES_MAX_INTERVALS + 1 }, (_, i) => ({ startSec: i, endSec: i + 0.5 }));
    expect(encodePauseRanges(many)).toBeNull();
  });

  test("an odd-length encoding is rejected", () => {
    expect(encodedPauseRangesSchema.safeParse([1, 2, 3]).success).toBe(false);
  });
});
