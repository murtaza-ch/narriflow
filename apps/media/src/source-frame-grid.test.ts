import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { productionWorkerProcessModule as worker } from "./worker-process";
import { firstGridSlotAtOrAfter, gridTieBiasMicroseconds, sourceFrameGridFilter, sourceFrameGridInputArgs } from "./source-frame-grid";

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
		// The tie bias (an eighth of a slot) is added only for the rounding: the way back subtracts the seek alone.
		expect(sourceFrameGridFilter(ntsc, 4)).toBe(
			"settb=AVTB,setpts=PTS+4005213,fps=24000/1001:start_time=4.004000:eof_action=pass,settb=AVTB,setpts=PTS-4000000",
		);
		expect(sourceFrameGridFilter({ numerator: 15, denominator: 1 }, 0)).toBe(
			"settb=AVTB,setpts=PTS+8333,fps=15:start_time=0.000000:eof_action=pass,settb=AVTB,setpts=PTS-0",
		);
	});

	test("the tie bias is an eighth of a slot, far above the seek's timestamp rounding", () => {
		expect(gridTieBiasMicroseconds({ numerator: 15, denominator: 1 })).toBe(8333);
		expect(gridTieBiasMicroseconds({ numerator: 30, denominator: 1 })).toBe(4166);
		expect(gridTieBiasMicroseconds({ numerator: 60, denominator: 1 })).toBe(2083);
		// Larger than half a tick of the coarsest common time bases (1/1000 and 1/600) at the fastest realistic grid.
		expect(gridTieBiasMicroseconds({ numerator: 60, denominator: 1 })).toBeGreaterThan(1667);
	});

	test("the grid's video input decodes from the keyframe before the seek and counts nothing from it", () => {
		expect(sourceFrameGridInputArgs(4.02)).toEqual(["-noaccurate_seek", "-ss", "4.02"]);
		expect(sourceFrameGridInputArgs(4.02)).not.toContain("-t");
	});
});

/**
 * The one property the grid exists for, on real files: for any seek S, every
 * slot from the first one at or after S shows exactly the picture the same slot
 * shows in a from-0 normalization of the source, including a slot inside a gap
 * (the frame before it), a slot on a rounding tie, and the window's last slots.
 * Compared by a hash of every output frame, with the production filter and
 * input arguments. Pictures are all different (`testsrc2`), the clock is
 * sparse, the encode has no B-frames and a keyframe every four frames.
 */
describe("source frame grid, on real files", () => {
	const signal = new AbortController().signal;
	const ffmpeg = (args: string[]) =>
		worker.execute({ command: "ffmpeg", args: ["-hide_banner", "-loglevel", "error", "-y", ...args], signal, deadlineMs: 60_000, captureStdout: true });
	const encode = ["-fps_mode", "vfr", "-c:v", "libx264", "-bf", "0", "-g", "4", "-pix_fmt", "yuv420p"];
	const fixtures = [
		// Frames at 0.5 s on a 15 fps grid: every other frame is exactly half a slot from two slots.
		{ name: "2 fps clock with every fifth frame missing, mp4", file: "slow.mp4", rate: { numerator: 15, denominator: 1 },
			args: ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=2:d=40", "-vf", "select='not(eq(mod(n,5),3))'", ...encode],
			seeks: [0.037, 3.5, 3.503, 3.999, 4.0, 4.4, 4.5, 4.501, 6.2, 7.5, 12.3, 20.017] },
		// Millisecond time base: the seek's own shift rounds to a millisecond.
		{ name: "the same clock in a Matroska file (1/1000 time base)", file: "slow.mkv", rate: { numerator: 15, denominator: 1 },
			args: ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=2:d=40", "-vf", "select='not(eq(mod(n,5),3))'", ...encode],
			seeks: [0.037, 3.5, 3.503, 4.0, 4.4, 4.5, 6.2, 12.3, 20.017] },
		// 1/600 (QuickTime): four frames in twelve, 0.27 s gaps, again on ties.
		{ name: "a 30 fps clock keeping four frames in twelve, 1/600 time base", file: "burst.mov", rate: { numerator: 15, denominator: 1 },
			args: ["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=40", "-vf", "select='lt(mod(n,12),4)'", ...encode, "-video_track_timescale", "600"],
			seeks: [0.037, 4.9, 4.903, 4.97, 5.1, 5.19, 5.2, 9.31, 17.77] },
	];

	for (const fixture of fixtures) {
		test(`every slot after any seek is the from-0 picture: ${fixture.name}`, async () => {
			await worker.withScratchDirectory("narriflow-grid-slots-", async (directory) => {
				const sourcePath = join(directory, fixture.file);
				await ffmpeg([...fixture.args.slice(0, 4), ...fixture.args.slice(4), sourcePath]);
				const rate = fixture.rate.numerator / fixture.rate.denominator;
				const hashes = async (input: string[], filter: string, seekUs: number, durationSec?: number) => {
					const { stdout } = await ffmpeg([
						...input, "-i", sourcePath, "-an", "-vf", `${filter},scale=16:16,format=gray`, "-fps_mode", "passthrough",
						...(durationSec ? ["-t", String(durationSec)] : []), "-f", "framemd5", "-",
					]);
					const lines = new TextDecoder().decode(stdout).split("\n");
					expect(lines).toContain("#tb 0: 1/1000000");
					const slots = new Map<number, string>();
					for (const line of lines.filter((candidate) => candidate && !candidate.startsWith("#"))) {
						const fields = line.split(",").map((field) => field.trim());
						slots.set(Math.round(((Number(fields[2]) + seekUs) * rate) / 1_000_000), fields[5]!);
					}
					return slots;
				};
				const fromZero = await hashes([], sourceFrameGridFilter(fixture.rate, 0), 0);
				expect(fromZero.size).toBeGreaterThan(100);
				for (const seekSec of fixture.seeks) {
					const first = firstGridSlotAtOrAfter(seekSec, fixture.rate);
					const slots = await hashes(sourceFrameGridInputArgs(seekSec), sourceFrameGridFilter(fixture.rate, seekSec), first.seekUs, 3);
					// Every slot of the window, from the first at or after the seek: no gap in the slot sequence and nothing different.
					const lastSlot = Math.ceil(((seekSec + 3) * rate) - 1e-9) - 1;
					const differing = [...slots].filter(([slot, hash]) => fromZero.get(slot) !== hash).map(([slot]) => slot);
					const missing = Array.from({ length: lastSlot - first.slot + 1 }, (_, index) => first.slot + index).filter((slot) => !slots.has(slot));
					expect({ seekSec, firstSlot: Math.min(...slots.keys()), differing, missing }).toEqual({ seekSec, firstSlot: first.slot, differing: [], missing: [] });
				}
			});
		}, 120_000);
	}
});
