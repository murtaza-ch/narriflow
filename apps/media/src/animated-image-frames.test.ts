import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnimatedImageError, animatedFrameIndexAt, animatedFrameSchedule, openAnimatedImage } from "@narriflow/composition-plan/animated-image";
import sharp from "sharp";
import { frameRateFraction, linkFrameSequence, prepareAnimatedSequences, writeAnimatedFrames } from "./animated-image-frames";
import { FIXTURE_COLORS, redBlueLimeGif, solidColorGif } from "./animated-image.fixtures";

let work: string;
let gifPath: string;

beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "narriflow-animated-frames-"));
	gifPath = join(work, "three.gif");
	await writeFile(gifPath, redBlueLimeGif());
});
afterAll(() => rm(work, { recursive: true, force: true }));

const listing = async (dir: string) => (await readdir(dir)).sort();

describe("writeAnimatedFrames", () => {
	test("writes exactly the frames asked for, each equal to the shared decoder's picture", async () => {
		const dir = join(work, "frames-set");
		const info = await writeAnimatedFrames(gifPath, dir, new Set([2, 0]));
		expect(await listing(dir)).toEqual(["f_0.png", "f_2.png"]);
		expect(info).toMatchObject({ width: 8, height: 8, frameCount: 3, durationMs: 230 });
		const decoder = openAnimatedImage(await readFile(gifPath));
		for (const index of [0, 2]) {
			const { data, info: png } = await sharp(join(dir, `f_${index}.png`)).raw().toBuffer({ resolveWithObject: true });
			expect([png.width, png.height, png.channels]).toEqual([8, 8, 4]);
			expect(new Uint8Array(data)).toEqual(new Uint8Array(decoder.frame(index).buffer));
		}
		// Frame 2 is lime; the picture really is that colour.
		const { data } = await sharp(join(dir, "f_2.png")).raw().toBuffer({ resolveWithObject: true });
		expect([...data.subarray(0, 4)]).toEqual([(FIXTURE_COLORS[2] >> 16) & 255, (FIXTURE_COLORS[2] >> 8) & 255, FIXTURE_COLORS[2] & 255, 255]);
	});

	test("takes the set from the file's own info, opening it once", async () => {
		const dir = join(work, "frames-fn");
		let calls = 0;
		await writeAnimatedFrames(gifPath, dir, (info) => {
			calls += 1;
			return new Set([info.frameCount - 1]);
		});
		expect(calls).toBe(1);
		expect(await listing(dir)).toEqual(["f_2.png"]);
	});

	test("refuses a frame the GIF does not have", async () => {
		await expect(writeAnimatedFrames(gifPath, join(work, "frames-bad"), new Set([3]))).rejects.toThrow(RangeError);
	});

	test("a damaged file is an AnimatedImageError, not a partial render", async () => {
		const damaged = join(work, "damaged.gif");
		await writeFile(damaged, new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0]));
		await expect(writeAnimatedFrames(damaged, join(work, "frames-damaged"), new Set([0]))).rejects.toBeInstanceOf(AnimatedImageError);
		// A valid header whose pixel data was cut off fails when the frame decodes.
		const bytes = redBlueLimeGif();
		const cut = join(work, "cut.gif");
		await writeFile(cut, bytes.slice(0, bytes.length - 12));
		await expect(writeAnimatedFrames(cut, join(work, "frames-cut"), new Set([0, 1, 2]))).rejects.toBeInstanceOf(AnimatedImageError);
	});

	test("a GIF past the shared limits is refused before any frame is decoded", async () => {
		const frames = Array.from({ length: 1001 }, (_, index) => ({ colorIndex: index % 4, delayCs: 10 }));
		const heavy = join(work, "heavy.gif");
		await writeFile(heavy, solidColorGif(frames, 2));
		const dir = join(work, "frames-heavy");
		await expect(writeAnimatedFrames(heavy, dir, new Set([0]))).rejects.toMatchObject({ code: "too_many_frames" });
		await expect(readdir(dir)).rejects.toThrow();
	});
});

describe("linkFrameSequence", () => {
	test("links s_000000 upward to the frame PNGs in order and returns the %06d pattern", async () => {
		const frames = join(work, "link-frames");
		await writeAnimatedFrames(gifPath, frames, new Set([0, 1, 2]));
		const dir = join(work, "link-seq");
		const pattern = await linkFrameSequence(frames, dir, [1, 1, 2, 0]);
		expect(pattern).toBe(join(dir, "s_%06d.png"));
		expect(await listing(dir)).toEqual(["s_000000.png", "s_000001.png", "s_000002.png", "s_000003.png"]);
		const targets = await Promise.all([0, 1, 2, 3].map((index) => readlink(join(dir, `s_${String(index).padStart(6, "0")}.png`))));
		expect(targets.map((target) => target.split("/").at(-1))).toEqual(["f_1.png", "f_1.png", "f_2.png", "f_0.png"]);
		// Absolute, so the sequence works from any working directory.
		expect(targets.every((target) => target.startsWith("/"))).toBe(true);
	});

	test("a 10 minute overlay at 60 fps builds 36,000 links over the GIF's own three PNGs", async () => {
		const frames = join(work, "long-frames");
		await writeAnimatedFrames(gifPath, frames, new Set([0, 1, 2]));
		const info = openAnimatedImage(await readFile(gifPath)).info;
		const schedule = animatedFrameSchedule(info, { activeStartSec: 0, activeEndSec: 600, sourceStartSec: 0, frameRate: { numerator: 60, denominator: 1 } });
		expect(schedule.frameIndexes).toHaveLength(36_000);
		const dir = join(work, "long-seq");
		await linkFrameSequence(frames, dir, schedule.frameIndexes);
		expect(await readdir(dir)).toHaveLength(36_000);
		expect(await listing(frames)).toEqual(["f_0.png", "f_1.png", "f_2.png"]);
		expect(await readlink(join(dir, "s_035999.png"))).toBe(join(frames, `f_${schedule.frameIndexes[35_999]}.png`));
	});
});

describe("frameRateFraction", () => {
	test("the adapter's rational text is exact", () => {
		expect(frameRateFraction("30000/1001")).toEqual({ numerator: 30000, denominator: 1001 });
		expect(frameRateFraction("24000/1001")).toEqual({ numerator: 24000, denominator: 1001 });
		expect(frameRateFraction("25")).toEqual({ numerator: 25, denominator: 1 });
	});

	test("a number is thousandths, an integer is itself", () => {
		expect(frameRateFraction(29.97)).toEqual({ numerator: 29970, denominator: 1000 });
		expect(frameRateFraction(23.976)).toEqual({ numerator: 23976, denominator: 1000 });
		expect(frameRateFraction(30)).toEqual({ numerator: 30, denominator: 1 });
	});

	test.each([0, -30, Number.NaN, Number.POSITIVE_INFINITY, 0.0004, "", "abc", "30/0", "0/1", "30/", "30 /1", "-30", "30/1001/2", "1e3"])("%p is refused", (rate) => {
		expect(() => frameRateFraction(rate as number | string)).toThrow(RangeError);
	});
});

describe("prepareAnimatedSequences", () => {
	const frameRate = { numerator: 30, denominator: 1 };

	test("two overlays of one GIF write its frames once and get two link directories", async () => {
		const dir = join(work, "prepare-two");
		await Bun.write(join(dir, ".keep"), "");
		const sequences = await prepareAnimatedSequences({
			workDir: dir,
			gifs: new Map([["visual_asset:g", gifPath]]),
			requests: [
				{ id: "a", sourceRef: "visual_asset:g", activeStartSec: 1, activeEndSec: 2, sourceStartSec: 0 },
				{ id: "b", sourceRef: "visual_asset:g", activeStartSec: 3, activeEndSec: 3.5, sourceStartSec: 0.1 },
			],
			frameRate,
		});
		const entries = await listing(dir);
		expect(entries.filter((entry) => entry.startsWith("animated-frames-"))).toEqual(["animated-frames-0"]);
		expect(entries.filter((entry) => entry.startsWith("animated-sequence-"))).toEqual(["animated-sequence-0", "animated-sequence-1"]);
		expect(sequences.get("a")!.pattern).not.toBe(sequences.get("b")!.pattern);
		expect(sequences.get("a")).toMatchObject({ firstOutputFrame: 30, frameCount: 30, frameRate });
		expect(sequences.get("b")).toMatchObject({ firstOutputFrame: 90, frameCount: 15 });
	});

	test("only the frames some schedule shows are written", async () => {
		const dir = join(work, "prepare-needed");
		// 50 ms from media time 0.11 s: output frames at 0.1 s (before the start), 0.1333 s, 0.1667 s: all blue.
		const sequences = await prepareAnimatedSequences({
			workDir: dir,
			gifs: new Map([["visual_asset:g", gifPath]]),
			requests: [{ id: "a", sourceRef: "visual_asset:g", activeStartSec: 5, activeEndSec: 5.05, sourceStartSec: 0.11 }],
			frameRate,
		});
		expect(sequences.get("a")!.frameCount).toBe(2);
		expect(await listing(join(dir, "animated-frames-0"))).toEqual(["f_1.png"]);
	});

	test("requests with the same range share one sequence, across ids", async () => {
		const dir = join(work, "prepare-shared");
		const sequences = await prepareAnimatedSequences({
			workDir: dir,
			gifs: new Map([["visual_asset:g", gifPath]]),
			requests: ["vertical", "square"].map((target) => ({ id: `layer:${target}`, sourceRef: "visual_asset:g", activeStartSec: 1, activeEndSec: 2, sourceStartSec: 0 })),
			frameRate,
		});
		expect(sequences.get("layer:vertical")).toBe(sequences.get("layer:square"));
		expect((await listing(dir)).filter((entry) => entry.startsWith("animated-sequence-"))).toEqual(["animated-sequence-0"]);
	});

	test("a slice shorter than one frame interval with no frame instant has no sequence and no directory", async () => {
		const dir = join(work, "prepare-empty");
		const sequences = await prepareAnimatedSequences({
			workDir: dir,
			gifs: new Map([["visual_asset:g", gifPath]]),
			// Frames at 1.0 s (before the start) and 1.0333 s (after the end).
			requests: [{ id: "tiny", sourceRef: "visual_asset:g", activeStartSec: 1.001, activeEndSec: 1.02, sourceStartSec: 0 }],
			frameRate,
		});
		expect(sequences.get("tiny")).toEqual({ pattern: "", frameRate, firstOutputFrame: 31, frameCount: 0 });
		expect((await listing(dir)).filter((entry) => entry.startsWith("animated-sequence-"))).toEqual([]);
		expect(await listing(join(dir, "animated-frames-0"))).toEqual([]);
	});

	test("every link points at the frame the preview's own call picks for that output frame", async () => {
		const dir = join(work, "prepare-parity");
		const sequences = await prepareAnimatedSequences({
			workDir: dir,
			gifs: new Map([["visual_asset:g", gifPath]]),
			requests: [{ id: "a", sourceRef: "visual_asset:g", activeStartSec: 1.09, activeEndSec: 2.31, sourceStartSec: 0.37 }],
			frameRate: { numerator: 30000, denominator: 1001 },
		});
		const sequence = sequences.get("a")!;
		const info = openAnimatedImage(await readFile(gifPath)).info;
		for (let j = 0; j < sequence.frameCount; j += 1) {
			const timeUs = Math.floor((2 * (sequence.firstOutputFrame + j) * 1001 * 1_000_000 + 30000) / (2 * 30000));
			const expected = animatedFrameIndexAt(info, Math.round(0.37 * 1e6) + timeUs - Math.round(1.09 * 1e6));
			const target = await readlink(sequence.pattern.replace("%06d", String(j).padStart(6, "0")));
			expect(target.split("/").at(-1)).toBe(`f_${expected}.png`);
		}
	});

	test("a damaged GIF fails the whole preparation with an AnimatedImageError", async () => {
		const damaged = join(work, "prepare-damaged.gif");
		await writeFile(damaged, new Uint8Array([1, 2, 3]));
		await expect(
			prepareAnimatedSequences({
				workDir: join(work, "prepare-fail"),
				gifs: new Map([["visual_asset:g", damaged]]),
				requests: [{ id: "a", sourceRef: "visual_asset:g", activeStartSec: 0, activeEndSec: 1, sourceStartSec: 0 }],
				frameRate,
			}),
		).rejects.toBeInstanceOf(AnimatedImageError);
	});
});
