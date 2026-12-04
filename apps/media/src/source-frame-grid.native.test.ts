import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	firstGridSlotAtOrAfter,
	resolveSourceFrameGridSeek,
	sourceFrameGridFilter,
	sourceFrameGridInputArgs,
	type GridFrameRate,
} from "./source-frame-grid";
import { productionWorkerProcessModule as worker } from "./worker-process";

/**
 * The property the grid exists for, on real files (FFmpeg + libx264 + libx265):
 * for ANY seek S, every grid slot from the first one at or after S shows
 * exactly the picture the same slot shows in a from-0 normalization of the
 * source, and no slot is missing. Compared by the md5 of every output frame
 * with the production input arguments, the production seek resolution and the
 * production filter.
 *
 * Four reviews found a new edge each in the same rule, so this is the gate and
 * it is broad: both codecs, 0 and 2 B-frames (closed GOPs, and one open GOP),
 * four container time bases, four gap patterns, a source whose video starts
 * after its container, and about 50 seeks per file that sit inside gaps, on
 * half-slot and 3/8-slot ties, on and just around keyframes (the B-frame
 * keyframes whose decoding time is before the seek and presentation time after
 * it), and a millisecond or less off a frame.
 */

const signal = new AbortController().signal;
const decoder = new TextDecoder();
const execute = async (command: string, args: string[]) =>
	decoder.decode((await worker.execute({ command, args, signal, deadlineMs: 120_000, captureStdout: true })).stdout);
const ffmpeg = (args: string[]) => execute("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

/** Runs `work` over `items` with at most `limit` in flight. */
async function pool<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (next < items.length) {
				const index = next++;
				results[index] = await work(items[index]!, index);
			}
		}),
	);
	return results;
}

type Codec = "h264" | "hevc";
interface Container {
	name: string;
	extension: string;
	args: string[];
}
const CONTAINERS: Container[] = [
	{ name: "mp4 1/1000", extension: "mp4", args: ["-video_track_timescale", "1000"] },
	{ name: "mp4 1/90000", extension: "mp4", args: ["-video_track_timescale", "90000"] },
	{ name: "mov 1/600", extension: "mov", args: ["-video_track_timescale", "600"] },
	{ name: "mov default", extension: "mov", args: [] },
];

/** `select` expression and source clock of one gap pattern. */
interface Pattern {
	name: string;
	source: string;
	select: string;
	seconds: number;
}

/** A deterministic generator (mulberry32), so the random pattern is the same file every run. */
function seeded(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function randomDropSelect(frames: number): string {
	const random = seeded(20261205);
	const keep: string[] = [];
	let n = 0;
	while (n < frames) {
		const run = 1 + Math.floor(random() * 4);
		const gap = Math.floor(random() * 5) === 0 ? 4 + Math.floor(random() * 9) : Math.floor(random() * 3);
		keep.push(`between(n,${n},${n + run - 1})`);
		n += run + gap;
	}
	return keep.join("+");
}

/** Ticket 29's evidence: a 3.5 s gap before a keyframe of a B-frame stream, so the keyframe's presentation time is more than a second after its decoding time. */
const LONG_GAP: Pattern = { name: "3.5 s gap", source: "testsrc2=s=160x90:r=30:d=12", select: "lt(mod(n,12),4)*not(between(n,180,275))", seconds: 12 };

const PATTERNS: Pattern[] = [
	// Sol 11: a 2 fps clock with every fifth frame missing: every other frame is half a slot from two slots.
	{ name: "sparse", source: "testsrc2=s=160x90:r=2:d=30", select: "not(eq(mod(n,5),3))", seconds: 30 },
	// Sol 12 P1: four pictures in twelve 30 fps ticks (0.27 s gaps).
	{ name: "burst", source: "testsrc2=s=160x90:r=30:d=10", select: "lt(mod(n,12),4)", seconds: 10 },
	// Sol 12 P2: a 40 fps clock keeping the frames 0 and 1 of every six; 0.625 s sits on a 3/8-slot of the 15 fps grid.
	{ name: "keep 0,1 mod 6", source: "testsrc2=s=160x90:r=40:d=10", select: "eq(mod(n,6),0)+eq(mod(n,6),1)", seconds: 10 },
	{ name: "random drops", source: "testsrc2=s=160x90:r=30:d=10", select: randomDropSelect(300), seconds: 10 },
];

interface Variant {
	codec: Codec;
	bframes: 0 | 2;
	/** x264 only: an open GOP (leading pictures before the keyframe). */
	openGop?: boolean;
}
const VARIANTS: Variant[] = [
	{ codec: "h264", bframes: 0 },
	{ codec: "h264", bframes: 2 },
	{ codec: "hevc", bframes: 0 },
	{ codec: "hevc", bframes: 2 },
];

function videoArgs(variant: Variant): string[] {
	if (variant.codec === "hevc") {
		return [
			"-c:v", "libx265", "-x265-params",
			`bframes=${variant.bframes}:b-adapt=0:keyint=30:min-keyint=1:scenecut=0:open-gop=0:pools=1:frame-threads=1:log-level=error`,
			"-tag:v", "hvc1",
		];
	}
	return [
		"-c:v", "libx264", "-bf", String(variant.bframes), "-g", "30", "-keyint_min", "1", "-sc_threshold", "0", "-b_strategy", "0",
		"-x264-params", `open-gop=${variant.openGop ? 1 : 0}`,
	];
}

interface Fixture {
	name: string;
	variant: Variant;
	container: Container;
	pattern: Pattern;
	/** The video starts this long after the container (an audio stream starts first). */
	videoOffsetSec?: number;
}

/** Every pair of (codec/B-frames, container, pattern) appears: the third level is the sum of the other two modulo 4. */
const FIXTURES: Fixture[] = [
	...VARIANTS.flatMap((variant, a) =>
		CONTAINERS.map((container, b): Fixture => {
			const pattern = PATTERNS[(a + b) % 4]!;
			return { name: `${variant.codec} bf${variant.bframes} ${container.name} ${pattern.name}`, variant, container, pattern };
		}),
	),
	{ name: "h264 bf2 open GOP mov default burst", variant: { codec: "h264", bframes: 2, openGop: true }, container: CONTAINERS[3]!, pattern: PATTERNS[1]! },
	{ name: "hevc bf2 mov default 3.5 s gap", variant: VARIANTS[3]!, container: CONTAINERS[3]!, pattern: LONG_GAP },
	{ name: "h264 bf2 mp4 1/1000 3.5 s gap", variant: VARIANTS[1]!, container: CONTAINERS[0]!, pattern: LONG_GAP },
	{ name: "hevc bf2 mov 1/600 3.5 s gap, video 22 ms after the container", variant: VARIANTS[3]!, container: CONTAINERS[2]!, pattern: LONG_GAP, videoOffsetSec: 0.022 },
	{ name: "hevc bf2 mp4 1/1000 sparse, video 22 ms after the container", variant: VARIANTS[3]!, container: CONTAINERS[0]!, pattern: PATTERNS[0]!, videoOffsetSec: 0.022 },
	{ name: "h264 bf2 mov 1/600 burst, video 22 ms after the container", variant: VARIANTS[1]!, container: CONTAINERS[2]!, pattern: PATTERNS[1]!, videoOffsetSec: 0.022 },
];

async function encodeFixture(fixture: Fixture, directory: string, label: string): Promise<string> {
	const path = join(directory, `${label}.${fixture.container.extension}`);
	const offset = fixture.videoOffsetSec;
	await ffmpeg([
		...(offset ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${fixture.pattern.seconds}`, "-itsoffset", String(offset)] : []),
		"-f", "lavfi", "-i", fixture.pattern.source,
		"-vf", `select='${fixture.pattern.select}'`, "-fps_mode", "vfr",
		...(offset ? ["-map", "1:v", "-map", "0:a", "-c:a", "aac"] : ["-an"]),
		...videoArgs(fixture.variant), "-pix_fmt", "yuv420p", ...fixture.container.args, path,
	]);
	return path;
}

/** Picture hash of every output slot of one run: `slot -> md5`, plus the slot of the run's first picture. */
async function slotHashes(params: {
	path: string;
	rate: GridFrameRate;
	seekSec: number;
	inputSeekSec: number;
	boundSec?: number;
}): Promise<Map<number, string>> {
	const first = firstGridSlotAtOrAfter(params.seekSec, params.rate);
	const output = await ffmpeg([
		...sourceFrameGridInputArgs(params.inputSeekSec), "-i", params.path, "-an", "-vf", sourceFrameGridFilter(params.rate, params.seekSec),
		"-fps_mode", "passthrough", ...(params.boundSec ? ["-t", String(params.boundSec)] : []), "-f", "framemd5", "-",
	]);
	const lines = output.split("\n");
	if (!lines.includes("#tb 0: 1/1000000")) throw new Error("grid output time base is not 1/1000000");
	const fps = params.rate.numerator / params.rate.denominator;
	const slots = new Map<number, string>();
	for (const line of lines.filter((candidate) => candidate && !candidate.startsWith("#"))) {
		const fields = line.split(",").map((field) => field.trim());
		slots.set(Math.round(((Number(fields[2]) + first.seekUs) * fps) / 1_000_000), fields[5]!);
	}
	return slots;
}

interface PacketFacts {
	frames: number[];
	keys: number[];
}
async function packetFacts(path: string): Promise<PacketFacts> {
	const json = JSON.parse(
		await execute("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags:format=start_time", "-of", "json", path]),
	) as { packets: Array<{ pts_time: string; flags: string }>; format: { start_time: string } };
	const start = Number(json.format.start_time);
	const packets = json.packets.map((packet) => ({ time: Number(packet.pts_time) - start, key: packet.flags.includes("K") })).sort((a, b) => a.time - b.time);
	return { frames: packets.map((packet) => packet.time), keys: packets.filter((packet) => packet.key).map((packet) => packet.time) };
}

/** The seeks of one file: inside gaps, on ties, around keyframes, a hair off frames. At least 40, all after 0.05 and before the last 2 s. */
function seeksFor(facts: PacketFacts, rate: GridFrameRate): number[] {
	const fps = rate.numerator / rate.denominator;
	const last = facts.frames[facts.frames.length - 1]! - 1.9;
	const seeks = new Set<number>();
	const add = (seek: number) => {
		if (seek > 0.05 && seek < last) seeks.add(Math.round(seek * 1_000_000) / 1_000_000);
	};
	const offsets = [0, 0.0001, 0.0004, 0.0011, 0.0034, 0.0111, -0.0011];
	const step = Math.max(1, Math.floor(facts.frames.length / 14));
	for (let index = 3, n = 0; index < facts.frames.length; index += step, n++) add(facts.frames[index]! + offsets[n % offsets.length]!);
	// Inside gaps (more than two slots between neighbours): the middle, a slot after the previous frame, a slot before the next one.
	let gaps = 0;
	for (let index = 1; index < facts.frames.length && gaps < 9; index++) {
		const before = facts.frames[index - 1]!;
		const after = facts.frames[index]!;
		if (after - before > 2.2 / fps) {
			add((before + after) / 2);
			add(before + 1 / fps);
			add(after - 1 / fps);
			for (let inside = before + 0.7; inside < after - 0.3; inside += 0.7) add(inside);
			gaps++;
		}
	}
	// Half-slot and 3/8-slot ties next to frames.
	for (let index = 5; index < facts.frames.length; index += step * 2) {
		const slot = Math.floor(facts.frames[index]! * fps);
		for (const fraction of [0.5, 0.375, 0.625]) add((slot + fraction) / fps);
	}
	// Around keyframes: on one, just after, just before.
	for (const key of facts.keys.slice(1)) for (const shift of [0, 0.0005, 1 / fps, -0.0005, -1 / fps]) add(key + shift);
	return [...seeks].sort((a, b) => a - b);
}

describe("source frame grid: every seek keeps every slot's picture", () => {
	test(`the property matrix (${FIXTURES.length} files, >= 40 seeks each)`, async () => {
		const startedAt = performance.now();
		const report: Array<{ fixture: string; seeks: number; resolved: number; early: number }> = [];
		const failures: unknown[] = [];
		await worker.withScratchDirectory("narriflow-grid-property-", async (directory) => {
			await pool(FIXTURES, 6, async (fixture, index) => {
				const path = await encodeFixture(fixture, directory, `f${index}`);
				const inspection = await worker.inspectMedia({ sourcePath: path, signal, deadlineMs: 60_000 });
				const rate = inspection.videoClock?.constantRate;
				if (!rate) {
					failures.push({ fixture: fixture.name, problem: "inspection chose no grid" });
					return;
				}
				const facts = await packetFacts(path);
				const fromZero = await slotHashes({ path, rate, seekSec: 0, inputSeekSec: 0 });
				if (fromZero.size < 30) failures.push({ fixture: fixture.name, problem: "from-0 normalization too short", slots: fromZero.size });
				const seeks = seeksFor(facts, rate);
				if (seeks.length < 40) failures.push({ fixture: fixture.name, problem: "fewer than 40 seeks", seeks: seeks.length });
				let early = 0;
				await pool(seeks, 4, async (seekSec) => {
					const inputSeekSec = await resolveSourceFrameGridSeek({ workerProcess: worker, sourcePath: path, seekSec, rate, signal, deadlineMs: 60_000 });
					if (inputSeekSec < seekSec - 1 - 0.000002) early++;
					const first = firstGridSlotAtOrAfter(seekSec, rate);
					const windowSec = 1.5;
					const slots = await slotHashes({ path, rate, seekSec, inputSeekSec, boundSec: windowSec });
					// The output `-t` keeps a slot whose seek-relative microsecond time is below the window: the slot before the first one at or after its bound.
					const lastSlot = firstGridSlotAtOrAfter((first.seekUs + windowSec * 1_000_000) / 1_000_000, rate).slot - 1;
					const wrong: number[] = [];
					const missing: number[] = [];
					for (let slot = first.slot; slot <= lastSlot; slot++) {
						const hash = slots.get(slot);
						if (hash === undefined) missing.push(slot);
						else if (hash !== fromZero.get(slot)) wrong.push(slot);
					}
					const extra = [...slots.keys()].filter((slot) => slot < first.slot || slot > lastSlot);
					if (wrong.length > 0 || missing.length > 0 || extra.length > 0) {
						failures.push({ fixture: fixture.name, seekSec, inputSeekSec, firstSlot: first.slot, wrong, missing, extra });
					}
				});
				report.push({ fixture: fixture.name, seeks: seeks.length, resolved: seeks.length, early });
			});
		});
		const seconds = Math.round((performance.now() - startedAt) / 100) / 10;
		console.log(`grid property matrix: ${report.length} files, ${report.reduce((sum, row) => sum + row.seeks, 0)} seeks, ${seconds} s`);
		console.log(report.sort((a, b) => a.fixture.localeCompare(b.fixture)).map((row) => `${row.fixture}: ${row.seeks} seeks, ${row.early} moved earlier than 1 s by the check`).join("\n"));
		expect(failures).toEqual([]);
		expect(report).toHaveLength(FIXTURES.length);
		// The B-frame keyframe case (decoding time before the seek, presentation time after it) must actually have been met.
		expect(report.filter((row) => row.early > 0).length).toBeGreaterThan(0);
		// The fixtures with a 3.5 s gap are the ones a fixed 1 s margin cannot serve.
		for (const row of report.filter((candidate) => candidate.fixture.includes("3.5 s gap"))) expect(row.early).toBeGreaterThan(0);
	}, 600_000);
});

describe("source frame grid: the reviews' reproducers", () => {
	const hevcBursts = (extraGap: boolean) => [
		"-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=8", "-vf",
		`select='lt(mod(n,12),4)${extraGap ? "*not(between(n,180,209))" : ""}'`, "-fps_mode", "vfr",
		...videoArgs({ codec: "hevc", bframes: 2 }),
	];

	for (const extraGap of [false, true]) {
		test(`HEVC with B-frames: a seek into a ${extraGap ? "long" : "burst"} gap keeps every slot (Sol 12 P1)`, async () => {
			await worker.withScratchDirectory("narriflow-grid-bframes-", async (directory) => {
				const path = join(directory, "source.mov");
				await ffmpeg([...hevcBursts(extraGap), "-tag:v", "hvc1", path]);
				const seekSec = extraGap ? 6.1 : 5.8;
				const packets = JSON.parse(
					await execute("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_packets", "-show_entries", "packet=pts_time,dts_time,flags", "-of", "json", path]),
				).packets as Array<{ flags: string; pts_time: string; dts_time: string }>;
				// The keyframe the demuxer lands on: decoding time before the seek, presentation time after it.
				expect(packets.find((p) => p.flags.includes("K") && Number(p.dts_time) < seekSec && Number(p.pts_time) > seekSec)).toBeDefined();
				const rate = (await worker.inspectMedia({ sourcePath: path, signal, deadlineMs: 30_000 })).videoClock?.constantRate;
				expect(rate).toEqual({ numerator: 15, denominator: 1 });
				if (!rate) return;
				const fromZero = await slotHashes({ path, rate, seekSec: 0, inputSeekSec: 0 });
				// The naive seek of one second earlier is not enough for the long gap's keyframe; the resolved one is.
				const inputSeekSec = await resolveSourceFrameGridSeek({ workerProcess: worker, sourcePath: path, seekSec, rate, signal, deadlineMs: 30_000 });
				expect(inputSeekSec).toBeGreaterThan(0);
				expect(inputSeekSec).toBeLessThanOrEqual(seekSec - 1);
				const window = await slotHashes({ path, rate, seekSec, inputSeekSec, boundSec: 1.5 });
				const first = firstGridSlotAtOrAfter(seekSec, rate).slot;
				expect(Math.min(...window.keys())).toBe(first);
				expect([...window].filter(([slot, hash]) => fromZero.get(slot) !== hash).map(([slot]) => slot)).toEqual([]);
			});
		}, 60_000);
	}

	test("a 40 fps clock keeping frames 0 and 1 of six: no seek moves a 3/8-slot tie (Sol 12 P2)", async () => {
		await worker.withScratchDirectory("narriflow-grid-ties-", async (directory) => {
			const path = join(directory, "source.mp4");
			await ffmpeg([
				"-f", "lavfi", "-i", "testsrc2=s=160x90:r=40:d=3", "-vf", "select='eq(mod(n,6),0)+eq(mod(n,6),1)'",
				"-fps_mode", "vfr", "-c:v", "libx264", "-bf", "0", "-g", "4", "-video_track_timescale", "1000", path,
			]);
			const rate = (await worker.inspectMedia({ sourcePath: path, signal, deadlineMs: 30_000 })).videoClock?.constantRate;
			expect(rate).toEqual({ numerator: 15, denominator: 1 });
			if (!rate) return;
			const fromZero = await slotHashes({ path, rate, seekSec: 0, inputSeekSec: 0 });
			const differing: unknown[] = [];
			for (const seekSec of [0.0001, 0.0004, 0.0006, 0.0011, 0.0034, 0.0036, 0.0111]) {
				const inputSeekSec = await resolveSourceFrameGridSeek({ workerProcess: worker, sourcePath: path, seekSec, rate, signal, deadlineMs: 30_000 });
				const window = await slotHashes({ path, rate, seekSec, inputSeekSec, boundSec: 1 });
				for (const [slot, hash] of window) if (fromZero.get(slot) !== hash) differing.push({ seekSec, slot });
			}
			expect(differing).toEqual([]);
		});
	}, 60_000);
});
