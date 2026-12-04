import { describe, expect, test } from "bun:test";
import { firstGridSlotAtOrAfter, resolveSourceFrameGridSeek, sourceFrameGridFilter, sourceFrameGridInputArgs } from "./source-frame-grid";

const ntsc = { numerator: 24000, denominator: 1001 };

// The slot of every frame after any seek, on real files: `source-frame-grid.native.test.ts`.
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

	test("the filter rounds the frames' own times onto slots, fills from the first one and returns to the seek clock", () => {
		// No `setpts=PTS+seek`: the input carries true timestamps (`-itsoffset`), so only the way back subtracts the seek.
		expect(sourceFrameGridFilter(ntsc, 4)).toBe(
			"settb=1001/24000,fps=24000/1001:start_time=4.004000:eof_action=pass,settb=AVTB,setpts=PTS-4000000",
		);
		expect(sourceFrameGridFilter({ numerator: 15, denominator: 1 }, 0)).toBe(
			"settb=1/15,fps=15:start_time=0.000000:eof_action=pass,settb=AVTB,setpts=PTS-0",
		);
		expect(sourceFrameGridFilter({ numerator: 15, denominator: 1 }, 4.02)).not.toContain("PTS+");
	});

	test("the grid's video input decodes from the resolved seek, keeps true timestamps and counts nothing from the keyframe", () => {
		expect(sourceFrameGridInputArgs(3.02)).toEqual(["-noaccurate_seek", "-ss", "3.020000", "-itsoffset", "3.020000"]);
		expect(sourceFrameGridInputArgs(3.02)).not.toContain("-t");
		// Both options carry the same text, so FFmpeg cancels them in integer microseconds: the shift never depends on the seek.
		expect(sourceFrameGridInputArgs(0.0004)).toEqual(["-noaccurate_seek", "-ss", "0.000400", "-itsoffset", "0.000400"]);
		// Decoding from the start needs no seek.
		expect(sourceFrameGridInputArgs(0)).toEqual([]);
	});
});

describe("resolving where the grid's input starts", () => {
	const rate = { numerator: 15, denominator: 1 };
	const signal = new AbortController().signal;
	/** A source whose first decoded picture, for each candidate seek, is given by `firstPtsMs(seek)`; null decodes nothing. */
	const source = (firstPtsMs: (seek: number) => number | null) => {
		const seeks: number[] = [];
		return {
			seeks,
			workerProcess: {
				async execute(request: { args: readonly string[] }) {
					const seek = Number(request.args[request.args.indexOf("-ss") + 1]);
					seeks.push(seek);
					const pts = firstPtsMs(seek);
					return { exitCode: 0, stdout: Buffer.from(pts === null ? "" : `#tb 0: 1/1000\n0, ${pts}, ${pts}, 1, 100, abc\n`) };
				},
			},
		};
	};
	const resolve = (fake: ReturnType<typeof source>, seekSec: number) =>
		resolveSourceFrameGridSeek({ workerProcess: fake.workerProcess as never, sourcePath: "s.mp4", seekSec, rate, signal, deadlineMs: 1000 });

	test("a keyframe at or before the first slot is accepted one second before the window", async () => {
		const fake = source((seek) => (seek - 0.5) * 1000);
		expect(await resolve(fake, 5)).toBe(4);
		expect(fake.seeks).toEqual([4]);
	});

	test("a landing keyframe after the first slot sends the seek earlier until a keyframe is at or before it", async () => {
		// Every candidate lands on the keyframe at 9.2 s while the window is inside the gap before it, then on one at 2.8 s.
		const fake = source((seek) => (seek > 5 ? 9200 : 2800));
		expect(await resolve(fake, 8)).toBe(4);
		expect(fake.seeks).toEqual([7, 6, 4]);
	});

	test("a picture exactly on the first slot counts, one slot after it does not", async () => {
		// Seek 3: the first slot is 45 at 3.0 s.
		expect(await resolve(source(() => 3000), 3)).toBe(2);
		const fake = source((seek) => (seek > 1 ? 3067 : 0));
		expect(await resolve(fake, 3)).toBe(1.0);
	});

	test("an unreadable candidate moves earlier, and the start is where the source begins", async () => {
		expect(await resolve(source(() => null), 5)).toBe(0);
		expect(await resolve(source(() => 9999), 0.8)).toBe(0);
		expect(await resolve(source(() => 9999), 0)).toBe(0);
	});
});
