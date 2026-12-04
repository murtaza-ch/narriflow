import { describe, expect, test } from "bun:test";
import { firstGridSlotAtOrAfter, sourceFrameGridFilter } from "./source-frame-grid";

const ntsc = { numerator: 24000, denominator: 1001 };

describe("source frame grid", () => {
	test("the first slot is the first whose microsecond time is not before the seek", () => {
		expect(firstGridSlotAtOrAfter(0, ntsc)).toEqual({ slot: 0, timeUs: 0, seekUs: 0 });
		// 4.0 s is 95.904 slots in: slot 96 sits at 4.004 s.
		expect(firstGridSlotAtOrAfter(4, ntsc)).toEqual({ slot: 96, timeUs: 4_004_000, seekUs: 4_000_000 });
		// A seek exactly on a slot keeps it (slot 24 is 1.001 s).
		expect(firstGridSlotAtOrAfter(1.001, ntsc)).toEqual({ slot: 24, timeUs: 1_001_000, seekUs: 1_001_000 });
		// One microsecond past it moves to the next.
		expect(firstGridSlotAtOrAfter(1.001001, ntsc).slot).toBe(25);
	});

	test("no seek puts a frame at a negative time: the first slot is never before the seek", () => {
		for (let ms = 0; ms < 5000; ms += 7) {
			const { timeUs, seekUs } = firstGridSlotAtOrAfter(ms / 1000 + 0.0003, ntsc);
			expect(timeUs).toBeGreaterThanOrEqual(seekUs);
			expect(timeUs - seekUs).toBeLessThan(41_709);
		}
	});

	test("the filter restores source time, rounds onto slots from the first one and returns to the seek clock", () => {
		expect(sourceFrameGridFilter(ntsc, 4)).toBe(
			"settb=AVTB,setpts=PTS+4000000,fps=24000/1001:start_time=4.004000:eof_action=pass,settb=AVTB,setpts=PTS-4000000",
		);
		expect(sourceFrameGridFilter({ numerator: 15, denominator: 1 }, 0)).toBe(
			"settb=AVTB,setpts=PTS+0,fps=15:start_time=0.000000:eof_action=pass,settb=AVTB,setpts=PTS-0",
		);
	});
});
