import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	compositionAssetRef,
	planClipComposition,
	SCENE_LAYOUT_MIN_AUTO_SEC,
} from "@narriflow/composition-plan";
import { CLIP_PREPARATION_POLICY } from "@narriflow/services/clip-preparation-policy";
import {
	buildClipCutPlan,
	captionPresetSchema,
	editorDocumentSchema,
	sourceToEdited,
	studioEditsSchema,
} from "@narriflow/validators";
import {
	bindCompositionPlanAudioInputs,
	compileClipCompositionCommand,
	compileCompositionPlanAudioSchedule,
} from "./composition-ffmpeg-adapter";
import { buildClipPreviewArgs, HTTP_SOURCE_ARGS } from "./tasks/clip-preview";
import { parseSceneScores, sceneCutTimes } from "./tasks/scene-cuts";
import { executeFfmpegForTest } from "./ffmpeg-test-retry";
import { compositionOutputExpectation, validateRenderOutput } from "./render-output-validation";
import { parseRenderConfig } from "./render-config";
import { analyzeLayoutEvidence } from "./layout-evidence";
import { createLayoutEvidenceDetectors } from "./layout-evidence-runtime";
import { resolveSourceFrameGridSeek } from "./source-frame-grid";
import {
	productionWorkerProcessModule as worker,
	resolveDisplayGeometry,
	type WorkerMediaInspection,
	type WorkerProcessModule,
} from "./worker-process";

/**
 * One frame clock for camera boundaries. Evidence stores each boundary halfway
 * between the last frame of the old shot and the first frame of the new one, in
 * true source time (from the container start, as input `-ss` counts it), so a
 * render that seeks from any origin puts every frame on its own side: the
 * clip's start, a padded analysis start, a trim made after analysis or a kept
 * segment that starts beside the switch. The render must keep the first decoded
 * frame's offset from the seek instead of rebasing it to zero.
 *
 * Constant-rate fixtures: a 60000/1001 fps source switching on frames 313 and
 * 389, with a seek 7 ms and 11 ms past a frame (below and above half a frame,
 * 8.3 ms), and a source whose video starts 22 ms after its audio, with
 * B-frames.
 *
 * Variable-rate fixtures: a 30 fps clock with every fifth frame missing (index
 * mod 5 is 3), normalized onto the one frame grid of ticket 24: slots at k/R
 * (R = 24000/1001) anchored at source time 0. The detector, the proxy and the
 * render all see the same frame in slot k whatever their seek, so a boundary
 * halfway between two adjacent slots splits every consumer alike, and the
 * source behaves as a constant-rate one from there on. Each fixture has a
 * different missing-frame pattern beside the switch, and each variant renders
 * from six clip starts spread across one slot (41.7 ms).
 *
 * Sparse and burst fixtures (ticket 29): the same grid on sources whose gaps
 * span many slots, a 2 fps clock with every fifth frame missing (1 s gaps, on
 * a 15 fps grid) and a 30 fps clock keeping four frames in twelve. A seek that
 * falls inside a gap must still show, in every slot from the seek on, the
 * frame BEFORE the gap, exactly as an unseeked normalization does, so the grid
 * reads its video from an input that decodes from the keyframe before the seek
 * and keeps the predecessor (`sourceFrameGridInputArgs`, `resolveSourceFrameGridSeek`). The clips start at
 * the gap's first frame, inside the gap and just before its end.
 *
 * HEVC with two B-frames (ticket 31): the same fixtures encoded as the iPhone
 * does. A keyframe after a gap can have its decoding time before the seek and
 * its presentation time after it, so the seek of the grid's video input is
 * resolved by decoding (`resolveSourceFrameGridSeek`). Every other slot of every
 * seek on every codec, container and gap pattern is gated by
 * `source-frame-grid.native.test.ts`.
 */
/** Where the production code starts the grid's video input for a window opening at `seekSec`. */
const gridSeekOf = (sourcePath: string, seekSec: number, rate: { numerator: number; denominator: number }, signal: AbortSignal) =>
	resolveSourceFrameGridSeek({ workerProcess: worker, sourcePath, seekSec, rate, signal, deadlineMs: 60_000 });

/** Camera cuts as a preparation reads them: from the preview's own decode of the original. */
async function sceneCutsOf(sourcePath: string, probe: WorkerMediaInspection, window: { startSec: number; durationSec: number }, signal: AbortSignal): Promise<number[]> {
	return worker.withScratchDirectory("narriflow-camera-scores-", async (directory) => {
		const constantRate = probe.videoClock?.constantRate;
		const { stdout } = await execute(signal, localProxyArgs(buildClipPreviewArgs({
			sourcePath, outputPath: join(directory, "preview.mp4"), windowStartSec: window.startSec, windowDurationSec: window.durationSec,
			hasAudio: probe.hasAudio, frameRate: constantRate ?? probe.facts!.videos[0]!.rFrameRate!, variableClock: Boolean(constantRate),
			gridSeekSec: constantRate ? await gridSeekOf(sourcePath, window.startSec, constantRate, signal) : 0,
			sceneScores: true, maxHeight: 180, x264Preset: "ultrafast", x264Threads: "1",
		})));
		return sceneCutTimes(parseSceneScores(stdout.toString("utf8")), CLIP_PREPARATION_POLICY.observations.sceneCuts);
	});
}

const slotSec = 1001 / 24000;
const gridRate = 24000 / 1001;
const frameSec = 1001 / 60000;
/** The AAC priming gap in the offset fixture: audio and container start at
 *  4.978, the first video frame at 5.000. */
const OFFSET_VIDEO_START_SEC = 0.022;

type Spec = {
	label: string;
	/** Seconds per frame (or grid slot) of what the render sees. */
	frameSec: number;
	/** The first frame (grid slot) of the second and third camera. */
	cameraFrames: readonly [number, number];
	videoStartSec: number;
	/** The clip starts to render, one render each. */
	startSecs: number[];
	/** The window the Studio trims to after analysis. */
	trim: (startSec: number) => { startSec: number; endSec: number };
	/** Deletions last whole frames. A constant-rate source at 60000/1001 fps
	 *  loses 17.98 frames to a 0.3 s cut, close enough to 18 not to matter; a
	 *  grid slot is long enough that 7.19 slots would shift later frames by
	 *  nearly a slot against the edited-time anchors of an inserted scene. */
	wholeFrameCuts?: boolean;
	/** The constant rate the probe must have chosen for a variable-rate source. */
	frameRate?: { numerator: number; denominator: number };
	/** Scene lengths and anchors are written in 41.7 ms frames; a slower grid scales them to the same seconds. */
	insertScale?: number;
	/** Only these scenarios run, for specs that vary one thing beyond the clip start. */
	scenarioNames?: readonly string[];
	sourceArgs(sourcePath: string): string[];
	extraScenarios?: (spec: Spec) => Record<string, Scenario>;
};

type Scenario = {
	/** How long the clip plays, from its start, in source seconds. */
	durationSec: number;
	/** Analysis starts at the clip (unpadded) or at the real padded preview start. */
	padded: boolean;
	deletedRanges?: (clipStartSec: number) => { startSec: number; endSec: number }[];
	insertedFrames?: number;
	/** The edited-time anchor of the inserted scene, in frames. */
	insertionFrame?: number;
	/** Frames lost to a leading sliver the plan absorbs. */
	sliver?: boolean;
	/** Moves the clip window after analysis, as a Studio trim does. */
	trim?: boolean;
	/** Whether the plan must hold the wide shot at the solo layout around it (`holdShortLayoutDepartures`). */
	held?: boolean;
};

const cfrSource = (outputTsOffset: number) => (sourcePath: string) => [
	"-f", "lavfi", "-i", "color=blue:s=320x180:r=60000/1001",
	"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8",
	"-vf",
	"drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='gte(n,313)'," +
		"drawbox=x=0:y=0:w=107:h=180:c=red:t=fill:enable='between(n,313,388)'," +
		"drawbox=x=213:y=0:w=107:h=180:c=green:t=fill:enable='between(n,313,388)'," +
		"drawbox=x=107:y=0:w=106:h=180:c=blue:t=fill:enable='gte(n,389)'",
	"-frames:v", "450",
	"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
	...(outputTsOffset ? ["-output_ts_offset", String(outputTsOffset)] : []),
	sourcePath,
];

const constantRateSpecs: Spec[] = [
	{ label: "seek below half a frame", startSec: 4.047, outputTsOffset: 0 },
	{ label: "seek above half a frame", startSec: 4.043, outputTsOffset: 0 },
	{ label: "video starts after the container", startSec: 4.047, outputTsOffset: 5 },
].map(({ label, startSec, outputTsOffset }) => ({
	label,
	frameSec,
	cameraFrames: [313, 389] as const,
	videoStartSec: outputTsOffset ? OFFSET_VIDEO_START_SEC : 0,
	startSecs: [startSec],
	trim: () => ({ startSec: 4.3, endSec: 7.0 }),
	sourceArgs: cfrSource(outputTsOffset),
	// The short-layout rule: a cut inside the 1.27 s wide shot leaves it 0.77 s on the edited timeline, between two
	// solo shots, so it keeps the solo shots' Fill and frames its own first subject from its first frame to its last.
	extraScenarios: (spec: Spec): Record<string, Scenario> => ({
		"held-departure": {
			durationSec: 3.2, padded: false, held: true,
			deletedRanges: () => [{ startSec: spec.videoStartSec + (spec.cameraFrames[0] + 11.5) * spec.frameSec, endSec: spec.videoStartSec + (spec.cameraFrames[0] + 41.5) * spec.frameSec }],
		},
	}),
}));

/** A variable-rate fixture's clock: native frame `index` is at `index / fps`
 *  seconds when `present(index)`, and the grid runs at `rate` slots a second. */
type Clock = { fps: number; rate: number; present: (index: number) => boolean; select: string };

/** A 30 fps clock, index mod 5 = 3 missing, on the 24000/1001 grid. */
const everyFifth: Clock = { fps: 30, rate: gridRate, present: (index) => index % 5 !== 3, select: "not(eq(mod(n,5),3))" };
/** A 2 fps clock, index mod 5 = 3 missing: one-second gaps, on a 15 fps grid. A frame sits on every second slot's
 *  midpoint (0.5 s is 7.5 slots), a rounding tie the grid rounds up whatever the seek. */
const sparseClock: Clock = { fps: 2, rate: 15, present: (index) => index % 5 !== 3, select: "not(eq(mod(n,5),3))" };
/** A 30 fps clock keeping four frames in twelve: 0.27 s gaps, on a 15 fps grid. */
const burstClock: Clock = { fps: 30, rate: 15, present: (index) => index % 12 < 4, select: "lt(mod(n,12),4)" };

/** The burst clock with frames 180 to 209 dropped as well: a 1.5 s gap (5.73 to 7.2 s), after which a B-frame stream's keyframe sits. */
const burstLongGapClock: Clock = {
	fps: 30, rate: 15, present: (index) => index % 12 < 4 && !(index >= 180 && index <= 209), select: "lt(mod(n,12),4)*not(between(n,180,209))",
};

/** The native frame grid slot `slot` shows: each frame is rounded onto a slot
 *  (half up, at its own time: the grid reads true timestamps, so no seek moves a tie),
 *  the later of two landing in one is kept, and the last is held into an empty one. */
function gridSlotNativeFrame(clock: Clock, slot: number): number {
	let shown = -1;
	for (let index = 0; index < 400; index += 1) {
		if (clock.present(index) && Math.round((index / clock.fps) * clock.rate) <= slot) shown = index;
	}
	return shown;
}

/** The first grid slot showing native frame `switchFrame` or later. */
function gridSlotOfSwitch(clock: Clock, switchFrame: number): number {
	let slot = 0;
	while (gridSlotNativeFrame(clock, slot) < switchFrame) slot += 1;
	return slot;
}

/** The variable-rate fixture's encode arguments: blue until `firstSwitch`, then
 *  red/green side panels on black (two people) until `secondSwitch`, then a
 *  blue centre panel on black. Frames the clock does not keep are dropped. The
 *  picture ends by its own duration, past every window a test reads: `-shortest`
 *  ended it at a different frame on each run, sometimes inside a window. */
function variableRateSourceArgs(clock: Clock, firstSwitch: number, secondSwitch: number, frames: number, encode: string[] = [], videoCodec = "libx264") {
	return (sourcePath: string): string[] => [
		"-f", "lavfi", "-i", `color=blue:s=320x180:r=${clock.fps}:d=13`,
		"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10",
		"-vf",
		`drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='gte(n,${firstSwitch})',` +
			`drawbox=x=0:y=0:w=107:h=180:c=red:t=fill:enable='between(n,${firstSwitch},${secondSwitch - 1})',` +
			`drawbox=x=213:y=0:w=107:h=180:c=green:t=fill:enable='between(n,${firstSwitch},${secondSwitch - 1})',` +
			`drawbox=x=107:y=0:w=106:h=180:c=blue:t=fill:enable='gte(n,${secondSwitch})',` +
			`select='${clock.select}'`,
		"-frames:v", String(frames),
		"-fps_mode", "vfr",
		"-c:v", videoCodec, ...encode, "-pix_fmt", "yuv420p", "-c:a", "aac",
		sourcePath,
	];
}

/** Six clip starts across one slot, the first at 4.000 s. */
const variableRateStarts = Array.from({ length: 6 }, (_, index) => 4 + (index * slotSec) / 6);

const variableRateSpecs: Spec[] = (
	[
		// 150 has both neighbours; 152 loses the frame after the switch's first
		// (153); 153 is itself missing; 154 loses the frame just before it (153).
		["both frames beside the switch exist", 150],
		["a frame is missing after the switch's first", 152],
		["the switch's own frame is missing", 153],
		["a frame is missing just before the switch", 154],
	] as const
).map(([label, switchFrame]) => {
	const cameraFrames = [gridSlotOfSwitch(everyFifth, switchFrame), gridSlotOfSwitch(everyFifth, switchFrame + 40)] as const;
	return {
		label: `variable rate, ${label}`,
		frameSec: slotSec,
		cameraFrames,
		videoStartSec: 0,
		startSecs: variableRateStarts,
		trim: (startSec: number) => ({ startSec: startSec + 0.253, endSec: startSec + 2.953 }),
		frameRate: { numerator: 24000, denominator: 1001 },
		wholeFrameCuts: true,
		sourceArgs: variableRateSourceArgs(everyFifth, switchFrame, switchFrame + 40, 240),
		// Review 10: a cut across a camera switch, whose retained frames on either
		// side sit at different distances from it, with and without a scene
		// inserted before it.
		extraScenarios: (spec: Spec): Record<string, Scenario> => {
			const across = () => [{ startSec: (spec.cameraFrames[0] - 1.6) * spec.frameSec, endSec: (spec.cameraFrames[0] + 2.7) * spec.frameSec }];
			const scaled = (frames: number) => Math.round(frames * (spec.insertScale ?? 1));
			return {
				"cut-across-switch": { durationSec: 3.2, padded: true, deletedRanges: across },
				"cut-across-switch-inserted": { durationSec: 3.2, padded: true, deletedRanges: across, insertedFrames: scaled(24), insertionFrame: scaled(12) },
			};
		},
	};
});

/**
 * Sparse and burst clocks (ticket 29). Each source has gaps of many slots, so a
 * clip that starts inside one must show the frame before the gap until the
 * next frame arrives. Sparse (Sol review 11): a 2 fps clock on a 15 fps grid,
 * switching on native frames 9 (4.5 s, slot 67.5) and 15, with 3.5 s the last
 * frame before the first gap and 4.5 s its end. Burst: four frames in twelve
 * at 30 fps on a 15 fps grid; the first switch's own frame (150) is inside a
 * gap, so the new camera first appears at 156, 0.27 s after the old one's last.
 */
const slowSpec = (label: string, clock: Clock, switches: readonly [number, number], frames: number, startSecs: number[], scenarioNames?: readonly string[], encoding?: { codec: string; args: string[] }): Spec => ({
	label,
	frameSec: 1 / clock.rate,
	cameraFrames: [gridSlotOfSwitch(clock, switches[0]), gridSlotOfSwitch(clock, switches[1])],
	videoStartSec: 0,
	startSecs,
	trim: (startSec: number) => ({ startSec: startSec + 0.253, endSec: startSec + 2.953 }),
	frameRate: { numerator: clock.rate, denominator: 1 },
	wholeFrameCuts: true,
	insertScale: 0.5,
	...(scenarioNames ? { scenarioNames } : {}),
	// B-frames off and a keyframe every eight frames: the input seek decodes from the keyframe before the clip.
	sourceArgs: variableRateSourceArgs(clock, switches[0], switches[1], frames, encoding?.args ?? ["-bf", "0", "-g", "8"], encoding?.codec),
	extraScenarios(spec) {
		const across = () => [{ startSec: (spec.cameraFrames[0] - 1.6) * spec.frameSec, endSec: (spec.cameraFrames[0] + 2.7) * spec.frameSec }];
		const wholeSlots = (clipStartSec: number) => [{ startSec: clipStartSec + 0.3, endSec: clipStartSec + 0.3 + Math.round(0.3 * spec.frameSec ** -1) * spec.frameSec }];
		return {
			"cut-across-switch": { durationSec: 3.2, padded: true, deletedRanges: across },
			"padded-deleted": { durationSec: 3.2, padded: true, deletedRanges: wholeSlots },
			"padded-inserted": { durationSec: 3.2, padded: true, insertedFrames: 2 * clock.rate },
		};
	},
});
// Clips this late start after the first switch, so only an analysis from the padded start sees it.
const lateScenarios: readonly string[] = ["padded", "padded-trimmed", "padded-deleted", "padded-inserted"] as const;
// The second switch (frame 12, 6.0 s) is inside every unpadded clip range, which ends 3.2 s after its start.
// No start sits on a slot or a cut's whole-slot offset: a frame exactly on a cut edge is a float tie of the test's own.
const sparseSpec = slowSpec("sparse 2 fps gaps", sparseClock, [9, 12], 20, [3.503, 3.607, 4.13, 4.208]);
variableRateSpecs.push(
	sparseSpec,
	// Starts at the end of the first gap: the last slots before the new camera, then the new camera itself.
	slowSpec("sparse 2 fps gaps, clips starting at the gap's end", sparseClock, [9, 12], 20, [4.403, 4.457, 4.503, 4.557], lateScenarios),
	// Sol's review 11 fixture: the second switch at 7.5 s is outside the 3.6 to 6.8 s clip, so only the padded analysis sees it.
	slowSpec("sparse 2 fps gaps, review 11 reproducer", sparseClock, [9, 15], 20, [3.6], ["padded"]),
	slowSpec("burst gaps", burstClock, [150, 190], 300, [4.903, 4.921]),
	// Clips starting inside the gap and at its end: the first deletion of the cut scenarios would precede them, and
	// an unpadded analysis would see an old camera shorter than its own sampling interval.
	slowSpec("burst gaps, clips starting inside the gap", burstClock, [150, 190], 300, [4.971, 5.003, 5.107, 5.191], lateScenarios),
	// The whole variant matrix (trims, cuts, inserts, padded) on an HEVC stream with two B-frames.
	slowSpec("burst gaps, HEVC with B-frames", burstClock, [150, 190], 300, [4.903, 4.921], undefined, {
		codec: "libx265",
		args: ["-x265-params", "bframes=2:b-adapt=0:keyint=30:min-keyint=1:scenecut=0:open-gop=0:pools=1:frame-threads=1:log-level=error", "-tag:v", "hvc1"],
	}),
	// Sol's review 12 fixture: HEVC with two B-frames, a closed GOP every 30 encoded pictures, and the second camera on the keyframe after
	// the gap: it sits at 7.2 s with its decoding time at 5.667 s, so a render starting in the gap (5.75 to 7.2 s) with an input seek after
	// 5.667 s decodes from it, never sees the picture before the gap and shows the new camera under the old crop. Ticket 31 seeks earlier.
	slowSpec("burst gaps, HEVC with B-frames after a 1.5 s gap", burstLongGapClock, [150, 216], 300, [5.5, 5.9, 6.1, 6.4], lateScenarios, {
		codec: "libx265",
		args: ["-x265-params", "bframes=2:b-adapt=0:keyint=30:min-keyint=1:scenecut=0:open-gop=0:pools=1:frame-threads=1:log-level=error", "-tag:v", "hvc1"],
	}),
);

test("the model of the sparse fixture puts the switches where the detector and the plan do", () => {
	// 4.5 s is slot 67.5, a tie that rounds up; 7.5 s is slot 112.5. The boundaries sit at 4.5 s and 7.5 s.
	expect([gridSlotOfSwitch(sparseClock, 9), gridSlotOfSwitch(sparseClock, 15)]).toEqual([68, 113]);
	// Slots 53 to 67 hold the frame before the gap (3.5 s).
	expect([52, 53, 60, 67, 68].map((slot) => gridSlotNativeFrame(sparseClock, slot))).toEqual([6, 7, 7, 7, 9]);
});

/** Deletions beside a switch are placed from the video's own first frame. */
const scenariosFor = (spec: Spec): Record<string, Scenario> => {
const scaled = (frames: number) => Math.round(frames * (spec.insertScale ?? 1));
const around = (clipStartSec: number, from: number, to: number) => ({
	startSec: clipStartSec + from,
	endSec: clipStartSec + from + (spec.wholeFrameCuts ? Math.round((to - from) / spec.frameSec) * spec.frameSec : to - from),
});
return {
	uncut: { durationSec: 3.2, padded: false },
	inserted: { durationSec: 3.2, padded: false, insertedFrames: scaled(60) },
	deleted: { durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0.3, 0.6)] },
	"deleted-start": { durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0, 0.3)] },
	"repeated-deletions": {
		durationSec: 3.2, padded: false,
		deletedRanges: (c) => [around(c, 0.3, 0.6), around(c, 1.8, 2.1)],
	},
	combined: {
		durationSec: 3.2, padded: false, insertedFrames: scaled(60),
		deletedRanges: (c) => [around(c, 0.3, 0.6)],
	},
	sliver: { durationSec: 3.2, padded: false, sliver: true, deletedRanges: (c) => [around(c, 0.05, 0.3)] },
	// Sol review 04: the analysis starts at the real four-second head padding.
	padded: { durationSec: 3.2, padded: true },
	// The clip is trimmed after analysis, at a start that falls between frames.
	"padded-trimmed": { durationSec: 3.2, padded: true, trim: true },
	// Kept segments start just after each switch: the render's seek origin is a segment, never the clip.
	"padded-cut": {
		durationSec: 3.2, padded: true,
		deletedRanges: () => [
			{ startSec: spec.videoStartSec + (spec.cameraFrames[0] - 2.5) * spec.frameSec, endSec: spec.videoStartSec + (spec.cameraFrames[0] + 3.5) * spec.frameSec },
			{ startSec: spec.videoStartSec + (spec.cameraFrames[1] - 2.5) * spec.frameSec, endSec: spec.videoStartSec + (spec.cameraFrames[1] + 2.5) * spec.frameSec },
		],
	},
	"padded-cut-inserted": {
		durationSec: 3.2, padded: true, insertedFrames: scaled(60),
		deletedRanges: () => [{ startSec: spec.videoStartSec + (spec.cameraFrames[0] - 2.5) * spec.frameSec, endSec: spec.videoStartSec + (spec.cameraFrames[0] + 3.5) * spec.frameSec }],
	},
	...(spec.extraScenarios?.(spec) ?? {}),
};
};

/** The proxy is built for an HTTP source; a local file takes the same args without the reconnect options, on every input. */
function localProxyArgs(args: string[]): string[] {
	const out = [...args];
	for (let at = out.indexOf(HTTP_SOURCE_ARGS[0]!); at >= 0; at = out.indexOf(HTTP_SOURCE_ARGS[0]!)) out.splice(at, HTTP_SOURCE_ARGS.length);
	return out;
}

const execute = (signal: AbortSignal, args: string[]) =>
	executeFfmpegForTest(() => worker.execute({
		command: "ffmpeg",
		args: ["-hide_banner", "-loglevel", "error", "-y", ...args],
		signal,
		deadlineMs: 30_000,
		captureStdout: true,
	}));

for (const spec of [...constantRateSpecs, ...variableRateSpecs]) {
	const boundaries = spec.cameraFrames.map((frame) => spec.videoStartSec + (frame - 0.5) * spec.frameSec);
	test.concurrent.each(Object.keys(scenariosFor(spec)).filter((name) => !spec.scenarioNames || spec.scenarioNames.includes(name)))(
		`${spec.label}: native camera cuts and layout switches share every frame (%s)`,
		async (name) => {
			const scenario = scenariosFor(spec)[name]!;
			await worker.withScratchDirectory("narriflow-camera-clock-", async (directory) => {
				const signal = new AbortController().signal;
				const run = (args: string[]) => execute(signal, args);
				const sourcePath = join(directory, "source.mp4");
				await run(spec.sourceArgs(sourcePath));
				const original = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
				if (spec.frameRate) expect(original.videoClock?.constantRate).toEqual(spec.frameRate);
				else expect(original.videoClock?.constantRate).toBeUndefined();
				if (spec.videoStartSec) {
					// Container and audio start before the video: the clock FFmpeg seeks on.
					const containerStart = original.facts!.format.startTimeSec!;
					expect(original.facts!.videos[0]!.startTimeSec! - containerStart).toBeCloseTo(OFFSET_VIDEO_START_SEC, 3);
				}
				const display = resolveDisplayGeometry(original);
				const source = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 5000 });
				const incorrectFrames: string[] = [];
				const analyses = new Map<string, Promise<Exclude<Awaited<ReturnType<typeof analyzeLayoutEvidence>>, { state: unknown }>>>();
				for (const clipStartSec of spec.startSecs) {
					const proxyPath = join(directory, `proxy-${clipStartSec}.mp4`);
					const outputPath = join(directory, `output-${clipStartSec}.mp4`);
					const analysisStartSec = scenario.padded ? 0.047 : clipStartSec;
					// What the plan renders: the trim if there is one, else the analysed clip.
					const trim = scenario.trim ? spec.trim(clipStartSec) : null;
					const startSec = trim?.startSec ?? clipStartSec;
					const endSec = trim?.endSec ?? clipStartSec + scenario.durationSec;
					const firstFrame = Math.ceil((startSec - spec.videoStartSec) / spec.frameSec - 1e-9);
					const endFrame = Math.ceil((endSec - spec.videoStartSec) / spec.frameSec - 1e-9);
					const deletedRanges = scenario.deletedRanges?.(startSec) ?? [];
					const insertedFrames = scenario.insertedFrames ?? 0;
					const insertionFrame = scenario.insertionFrame ?? Math.round(60 * (spec.insertScale ?? 1));
					const sceneBlocks = insertedFrames
						? [
								{
									id: "8ab9d330-688f-4574-932c-27ac661245c1",
									schemaVersion: 1,
									anchorSec: insertionFrame * spec.frameSec,
									durationSec: insertedFrames * spec.frameSec,
									content: { kind: "color", color: "#FFFF00" },
									motion: { entrance: "none", exit: "none" },
									templateSnapshot: null,
								},
							]
						: [];
					const analysisEndSec = scenario.padded ? original.durationSec! : clipStartSec + scenario.durationSec;
					const rangeDurationSec = analysisEndSec - analysisStartSec;
					// A padded analysis does not depend on the clip start: one analysis serves every seek.
					const analysisKey = `${analysisStartSec}:${rangeDurationSec}`;
					const evidence = await (analyses.get(analysisKey) ?? analyses.set(analysisKey, analyse()).get(analysisKey)!);
					async function analyse() {
						// Reproduce the real bug: a 30fps proxy cannot be the camera-cut clock.
						await run(["-ss", String(analysisStartSec), "-i", sourcePath, "-t", String(rangeDurationSec), "-r", "30", "-c:v", "libx264", "-an", proxyPath]);
						const face = (cx: number, h: number) => ({ cx, cy: 0.4, w: h * 0.75, h, score: 0.99 });
						const [firstCut, secondCut] = boundaries.map((boundary) => boundary - analysisStartSec) as [number, number];
						const samples = Array.from({ length: Math.floor(rangeDurationSec * 4) }, (_, index) => {
							const t = index / 4;
							return { t, faces: t >= firstCut && t < secondCut ? [face(0.16, 0.15), face(0.84, 0.15)] : [face(0.5, 0.3)], seams: [] };
						});
						const analysisWorker: WorkerProcessModule = {
							inspectMedia: (request) => worker.inspectMedia(request),
							withScratchDirectory: (prefix, work) => worker.withScratchDirectory(prefix, work),
							execute: (request) =>
								request.command === "python3"
									? Promise.resolve({
											exitCode: 0,
											stdout: Buffer.from(
												JSON.stringify(
													request.args[0]!.endsWith("pip_detect.py") ? { candidates: [], movingPxFrac: null } : { samples },
												),
											),
										})
									: worker.execute(request),
						};
						const evidence = await analyzeLayoutEvidence(
							{
								source: { identity: compositionAssetRef("source", "camera-clock"), width: display.width, height: display.height },
								clip: { id: "camera-clock", utterances: [] },
								// The analysed range is the proxy's window; the clip's trim and cuts are not an input.
								range: { startSec: analysisStartSec, endSec: analysisStartSec + rangeDurationSec },
								segment: { path: proxyPath, durationSec: rangeDurationSec },
								sceneCuts: await sceneCutsOf(sourcePath, original, { startSec: analysisStartSec, durationSec: rangeDurationSec }, signal),
								pipMotionThreshold: 0.12,
								signal,
								now: Date.now,
								delay: async () => {},
							},
							createLayoutEvidenceDetectors({ workerProcess: analysisWorker, config: parseRenderConfig({}), signal }),
						);
						if ("state" in evidence) throw new Error(`camera evidence ${evidence.reason}`);
						// Halfway between the old shot's last frame (grid slot for a
						// variable-rate source) and the new shot's first, in true source
						// seconds: no first-decoded-frame origin, no millisecond rounding.
						expect(evidence.scenes.map((scene) => scene.subjects.length)).toEqual([1, 2, 1]);
						expect(evidence.scenes[1]!.startSec).toBeCloseTo(boundaries[0]!, 5);
						expect(evidence.scenes[2]!.startSec).toBeCloseTo(boundaries[1]!, 5);
						return evidence;
					}
					const result = planClipComposition({
						document: editorDocumentSchema.parse({
							version: 1,
							clipStartSec: startSec,
							clipEndSec: endSec,
							captionPreset: captionPresetSchema.parse({ visible: false }),
							transcriptSlice: [],
							studioEdits: studioEditsSchema.parse({}),
							brollUrl: null,
							deletedRanges,
							sceneBlocks,
						}),
						source: { identity: evidence.sourceIdentity, kind: "video", width: 320, height: 180 },
						evidence: { layout: evidence },
						assets: { backgroundImage: { state: "missing" } },
						targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
					});
					if (result.status === "invalid") throw new Error(result.error.code);
					const cutPlan = buildClipCutPlan(deletedRanges, { startSec, endSec });
					expect(result.plan.editedDurationSec).toBeCloseTo(cutPlan.editedDurationSec + insertedFrames * spec.frameSec, 6);
					const renderArgs = compileClipCompositionCommand({
						sourcePath,
						outputPath,
						startSec,
						endSec,
						...(source.videoClock?.constantRate ? { gridSeekSec: await gridSeekOf(sourcePath, startSec, source.videoClock.constantRate, signal) } : {}),
						source,
						plan: result.plan,
						targetId: "vertical",
						cutPlan,
						audio: bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(result.plan), {}),
						encoder: { preset: "ultrafast", crf: "18" },
						assets: { subtitlePath: null },
					});
					// The render seeks on the container clock and never rebases video to its first frame.
					expect(renderArgs).not.toContain("-copyts");
					expect(renderArgs.slice(renderArgs.indexOf("-ss"), renderArgs.indexOf("-ss") + 2)).toEqual(["-ss", String(startSec)]);
					expect(renderArgs[renderArgs.indexOf("-filter_complex") + 1]).not.toMatch(/\[0:v\]setpts=PTS-STARTPTS/);
					await run(renderArgs);
					// Decode every output frame. The wide camera must be red/green, and the
					// solo cameras blue. A stale crop exposes black pixels at either cut.
					const decoded = await run(["-i", outputPath, "-vf", "crop=2:160:44:0,scale=2:4:flags=neighbor,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
					const bytesPerFrame = 24;
					const frameCount = decoded.stdout.length / bytesPerFrame;
					// Frames the render keeps, as offsets from the first frame at or after the clip start.
					const frameTime = (index: number) => spec.videoStartSec + (index + firstFrame) * spec.frameSec;
					const sourceFrames = Array.from({ length: endFrame - firstFrame }, (_, index) => index).filter(
						(index) =>
							!(scenario.sliver && frameTime(index) < startSec + 0.05) &&
							!deletedRanges.some((range) => frameTime(index) >= range.startSec && frameTime(index) < range.endSec),
					);
					// What each output frame shows: a source frame (its index in `sourceFrames`) or the inserted scene (-1). An uncut picture
					// keeps every frame. A cut one is placed on the output frame grid (`cutFrameGridChain`): each frame takes the slot
					// nearest its edited time, the later of two in one slot wins, an empty slot repeats the frame before it (the first
					// frame fills any slot before its own), and the picture has round(edited length × rate) slots.
					const insertionSec = insertionFrame * spec.frameSec;
					const shown = cutPlan.isUncut
						? Array.from({ length: sourceFrames.length + insertedFrames }, (_, frame) =>
								insertedFrames && frame >= insertionFrame && frame < insertionFrame + insertedFrames ? -1 : frame - (insertedFrames && frame >= insertionFrame ? insertedFrames : 0),
							)
						: (() => {
								const cutEdited = sourceFrames.map((index, at) => ({ at, sec: sourceToEdited(cutPlan.map, frameTime(index)) }));
								const placed = [
									...cutEdited.filter((frame) => frame.sec < insertionSec || !insertedFrames),
									...Array.from({ length: insertedFrames }, (_, k) => ({ at: -1, sec: insertionSec + k * spec.frameSec })),
									...(insertedFrames ? cutEdited.filter((frame) => frame.sec >= insertionSec).map((frame) => ({ ...frame, sec: frame.sec + insertedFrames * spec.frameSec })) : []),
								];
								return Array.from({ length: Math.round(result.plan.editedDurationSec / spec.frameSec) }, (_, slot) => (placed.findLast((frame) => Math.round(frame.sec / spec.frameSec) <= slot) ?? placed[0]!).at);
							})();
					if (frameCount !== shown.length) incorrectFrames.push(`seek ${clipStartSec}: ${frameCount} frames, expected ${shown.length}`);
					const output = await worker.inspectMedia({ sourcePath: outputPath, signal, deadlineMs: 5000 });
					expect(output.hasAudio).toBe(true);
					// Output starts at its own zero, picture and sound together: no lead-in
					// black or held frame (the frame count and the first frame's crop above).
					expect(Math.abs(output.facts!.videos[0]!.startTimeSec!)).toBeLessThan(0.001);
					expect(Math.abs(output.facts!.audios[0]!.startTimeSec!)).toBeLessThan(0.001);
					// A slot longer than 50 ms rounds the length by up to one slot.
					expect(Math.abs(output.durationSec! - result.plan.editedDurationSec)).toBeLessThan(Math.max(0.05, spec.frameSec));
					// The layout the plan shows for a kept source frame, found at its edited time. The wide shot is Split, or, when a cut leaves it a departure
					// from the solo Fill shorter than SCENE_LAYOUT_MIN_AUTO_SEC on the edited timeline, held at Fill on its own
					// first (red) subject. Either way every frame of it must show its own subjects: a crop that switches a frame
					// early or late shows black, the other subject or the blue solo frame.
					const sourceScenes = result.plan.targets[0]!.scenes.filter((scene) => scene.layout);
					const layoutAt = (sourceFrame: number) => {
						const editedSec = sourceToEdited(cutPlan.map, spec.videoStartSec + sourceFrame * spec.frameSec);
						return sourceScenes.find((scene) => scene.layout!.range.startSec <= editedSec && editedSec < scene.layout!.range.endSec)?.layout;
					};
					const wideLayouts = new Map<string, NonNullable<ReturnType<typeof layoutAt>>>();
					let wideFrames = 0;
					for (let frame = 0; frame < Math.min(frameCount, shown.length); frame += 1) {
						if (shown[frame] === -1) {
							const rgb = [...decoded.stdout.subarray(frame * bytesPerFrame, frame * bytesPerFrame + 3)];
							if (rgb[0]! < 200 || rgb[1]! < 200 || rgb[2]! > 60) incorrectFrames.push(`seek ${clipStartSec} frame ${frame}`);
							continue;
						}
						const sourceFrame = sourceFrames[shown[frame]!]! + firstFrame;
						const wide = sourceFrame >= spec.cameraFrames[0] && sourceFrame < spec.cameraFrames[1];
						const layout = layoutAt(sourceFrame);
						if (wide && layout) {
							wideFrames += 1;
							wideLayouts.set(`${layout.kind} ${layout.range.startSec}`, layout);
						}
						const held = wide && layout?.kind === "fill";
						for (const [offset, channel] of [[0, wide ? 0 : 2], [12, wide && !held ? 1 : wide ? 0 : 2]]) {
							const rgb = [...decoded.stdout.subarray(frame * bytesPerFrame + offset!, frame * bytesPerFrame + offset! + 3)];
							if (rgb[channel!]! < Math.max(...rgb.filter((_, index) => index !== channel)) + 40) incorrectFrames.push(`seek ${clipStartSec} frame ${frame} (source slot ${sourceFrame}, wide ${wide}, ${layout?.kind}) rgb ${rgb}`);
						}
					}
					// One layout scene for the whole wide shot, Split or held Fill, and the hold follows the rule: only a
					// shot under the limit is held, and one under it between two solo shots always is.
					const [wideLayout, ...otherLayouts] = [...wideLayouts.values()];
					if (!wideLayout || otherLayouts.length) incorrectFrames.push(`seek ${clipStartSec}: wide shot layouts ${[...wideLayouts.keys()]}`);
					else if (wideLayout.kind !== "split" && wideLayout.kind !== "fill") incorrectFrames.push(`seek ${clipStartSec}: wide shot shows ${wideLayout.kind}`);
					else {
						const held = wideLayout.kind === "fill";
						const wideSec = wideFrames * spec.frameSec;
						const between = sourceScenes.some((scene) => scene.layout!.range.endSec <= wideLayout.range.startSec + 1e-6) &&
							sourceScenes.some((scene) => scene.layout!.range.startSec >= wideLayout.range.endSec - 1e-6);
						if (held && wideSec >= SCENE_LAYOUT_MIN_AUTO_SEC + spec.frameSec / 2) incorrectFrames.push(`seek ${clipStartSec}: a ${wideSec} s wide shot held`);
						if (!held && between && !insertedFrames && wideSec < SCENE_LAYOUT_MIN_AUTO_SEC - spec.frameSec / 2) incorrectFrames.push(`seek ${clipStartSec}: a ${wideSec} s wide shot between solo shots not held`);
						if (scenario.held !== undefined && held !== scenario.held) incorrectFrames.push(`seek ${clipStartSec}: wide shot held ${held}, expected ${scenario.held}`);
					}
				}
				expect([...new Set(incorrectFrames)]).toEqual([]);
			});
		},
		120_000,
	);
}

/**
 * The Studio preview proxy of a variable-rate source sits on the same frame
 * grid as the render, from its own window start: proxy frame i is grid slot
 * ceil(start * R) + i, so before the first switch it shows the plain blue
 * frame, between the switches the wide shot (red on the left) and after the
 * second the solo frame (black on the left), and the first frame of each shot
 * is the slot the render and the detector name (`cameraFrames`).
 */
test("the preview proxy shows the render's grid slot on every variable-rate camera boundary at four window starts", async () => {
	await worker.withScratchDirectory("narriflow-camera-vfr-proxy-", async (directory) => {
		const signal = new AbortController().signal;
		const run = (args: string[]) => execute(signal, args);
		const spec = variableRateSpecs[3]!;
		const sourcePath = join(directory, "source.mp4");
		await run(spec.sourceArgs(sourcePath));
		const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
		const frameRate = probe.videoClock!.constantRate!;
		for (const windowStartSec of [4.02, 4.011, 4.0, 4.037]) {
			const outputPath = join(directory, `proxy-${windowStartSec}.mp4`);
			// The proxy is built for an HTTP source; a local file takes the same args without the reconnect options.
			const proxyArgs = buildClipPreviewArgs({
				sourcePath,
				outputPath,
				windowStartSec,
				windowDurationSec: 3.9,
				hasAudio: false,
				frameRate,
				variableClock: true,
				gridSeekSec: await gridSeekOf(sourcePath, windowStartSec, frameRate, signal),
				maxHeight: 180,
				x264Preset: "ultrafast",
				x264Crf: "18",
				x264Threads: "1",
			});
			await run(localProxyArgs(proxyArgs));
			const decoded = await run(["-i", outputPath, "-vf", "crop=2:2:2:90,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
			const frames = decoded.stdout.length / 12;
			const firstSlot = Math.ceil(windowStartSec * gridRate - 1e-9);
			expect(frames).toBe(Math.ceil((windowStartSec + 3.9) * gridRate - 1e-9) - firstSlot);
			const wrong: number[] = [];
			const firstWide: number[] = [];
			const firstSolo: number[] = [];
			for (let frame = 0; frame < frames; frame += 1) {
				const slot = firstSlot + frame;
				const rgb = [...decoded.stdout.subarray(frame * 12, frame * 12 + 3)];
				const channel = slot < spec.cameraFrames[0] ? 2 : slot < spec.cameraFrames[1] ? 0 : -1;
				const ok = channel < 0 ? Math.max(...rgb) < 60 : rgb[channel]! > Math.max(...rgb.filter((_, index) => index !== channel)) + 40;
				if (!ok) wrong.push(slot);
				if (rgb[0]! > 150 && firstWide.length === 0) firstWide.push(slot);
				if (rgb[0]! < 60 && slot > spec.cameraFrames[0] && firstSolo.length === 0) firstSolo.push(slot);
			}
			expect(wrong).toEqual([]);
			expect([firstWide[0], firstSolo[0]]).toEqual([...spec.cameraFrames]);
		}
	});
}, 60_000);

/**
 * Ticket 29: a proxy whose window opens inside a gap of many slots shows, in
 * every slot, the frame an unseeked normalization shows there: the frame before
 * the gap, until the next arrives. The proxy has audio, so its video comes from
 * its own keyframe-seeking input; audio keeps the exact seek and both streams
 * start where they always did.
 */
for (const [spec, windowStarts] of [
	[variableRateSpecs.find((candidate) => candidate.label === "sparse 2 fps gaps")!, [3.503, 3.6, 4.2, 4.45, 4.5]],
	[variableRateSpecs.find((candidate) => candidate.label === "burst gaps")!, [4.9, 4.971, 5.1, 5.19]],
	// HEVC with B-frames: windows inside the 1.5 s gap, whose keyframe has its decoding time before the window and its presentation time after it.
	[variableRateSpecs.find((candidate) => candidate.label === "burst gaps, HEVC with B-frames after a 1.5 s gap")!, [5.8, 6.1, 6.9, 7.1]],
] as const) {
	test(`the preview proxy of ${spec.label} shows the frame before the gap from every window start inside it`, async () => {
		await worker.withScratchDirectory("narriflow-camera-vfr-gap-proxy-", async (directory) => {
			const signal = new AbortController().signal;
			const run = (args: string[]) => execute(signal, args);
			const sourcePath = join(directory, "source.mp4");
			await run(spec.sourceArgs(sourcePath));
			const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
			const frameRate = probe.videoClock!.constantRate!;
			const rate = frameRate.numerator / frameRate.denominator;
			for (const windowStartSec of windowStarts) {
				const outputPath = join(directory, `proxy-${windowStartSec}.mp4`);
				await run(localProxyArgs(buildClipPreviewArgs({
					sourcePath, outputPath, windowStartSec, windowDurationSec: 3.93, hasAudio: true, frameRate, variableClock: true,
					gridSeekSec: await gridSeekOf(sourcePath, windowStartSec, frameRate, signal), maxHeight: 180, x264Preset: "ultrafast", x264Crf: "18", x264Threads: "1",
				})));
				const decoded = await run(["-i", outputPath, "-vf", "crop=2:2:2:90,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
				const frames = decoded.stdout.length / 12;
				const firstSlot = Math.ceil(windowStartSec * rate - 1e-9);
				expect({ windowStartSec, frames }).toEqual({ windowStartSec, frames: Math.ceil((windowStartSec + 3.93) * rate - 1e-9) - firstSlot });
				const wrong: string[] = [];
				for (let frame = 0; frame < frames; frame += 1) {
					const slot = firstSlot + frame;
					const rgb = [...decoded.stdout.subarray(frame * 12, frame * 12 + 3)];
					const channel = slot < spec.cameraFrames[0] ? 2 : slot < spec.cameraFrames[1] ? 0 : -1;
					const ok = channel < 0 ? Math.max(...rgb) < 60 : rgb[channel]! > Math.max(...rgb.filter((_, index) => index !== channel)) + 40;
					if (!ok) wrong.push(`slot ${slot}`);
				}
				expect({ windowStartSec, wrong }).toEqual({ windowStartSec, wrong: [] });
				// Picture and sound start where they did: sound at the window start, the picture at its first slot (under one slot later).
				const proxy = await worker.inspectMedia({ sourcePath: outputPath, signal, deadlineMs: 30_000 });
				expect(Math.abs(proxy.facts!.audios[0]!.startTimeSec!)).toBeLessThan(0.001);
				const videoStart = proxy.facts!.videos[0]!.startTimeSec!;
				expect(videoStart).toBeGreaterThanOrEqual(-0.001);
				expect(videoStart).toBeLessThan(1 / rate + 0.001);
				expect(videoStart).toBeCloseTo(firstSlot / rate - windowStartSec, 2);
			}
		});
	}, 90_000);
}

/**
 * Review 10: a slow variable-rate tail. A 10 s, 2 fps source (every fifth
 * frame missing, B-frames off) carries 11 s of audio, so its picture ends
 * exactly at 10.0 while sound runs on. The grid ends the picture at the
 * source's real video end and pads nothing: a window that reaches past it is
 * a short video and strict export validation rejects it, as it would a
 * constant-rate source; a window inside it validates. The preview proxy ends
 * its picture at 10.0 too, with audio on.
 */
async function slowTailFixture(directory: string, signal: AbortSignal) {
	const sourcePath = join(directory, "slow-tail.mp4");
	await execute(signal, [
		"-f", "lavfi", "-i", "color=blue:s=160x90:r=2:d=10",
		"-f", "lavfi", "-i", "sine=r=48000:d=11",
		"-vf", "select='not(eq(mod(n,5),3))'",
		"-fps_mode", "passthrough",
		"-c:v", "libx264", "-bf", "0", "-c:a", "aac",
		sourcePath,
	]);
	const source = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 30_000 });
	expect(source.videoClock?.constantRate).toEqual({ numerator: 15, denominator: 1 });
	return { sourcePath, source };
}

const videoEndOf = async (path: string, signal: AbortSignal) => {
	const probe = await worker.inspectMedia({ sourcePath: path, signal, deadlineMs: 30_000 });
	return probe.facts!.videos[0]!.endTimeSec!;
};

for (const [label, clipEndSec] of [
	["a window past the picture's end", 10.2],
	["a window inside the picture", 9.8],
] as const) {
	test(`a slow variable-rate tail keeps the source's real video end: ${label}`, async () => {
		await worker.withScratchDirectory("narriflow-vfr-tail-", async (directory) => {
			const signal = new AbortController().signal;
			const { sourcePath, source } = await slowTailFixture(directory, signal);
			const outputPath = join(directory, "out.mp4");
			const result = planClipComposition({
				document: editorDocumentSchema.parse({
					version: 1, clipStartSec: 0, clipEndSec, captionPreset: captionPresetSchema.parse({ visible: false }),
					transcriptSlice: [], deletedRanges: [], studioEdits: studioEditsSchema.parse({}), brollUrl: null, sceneBlocks: [],
				}),
				source: { identity: "source:slow-tail", kind: "video", width: 160, height: 90, hasAudio: true },
				evidence: { layout: null },
				assets: { backgroundImage: { state: "missing" } },
				targets: [{ id: "v", aspectRatio: "9:16", width: 90, height: 160 }],
			});
			if (result.status === "invalid") throw new Error(result.error.code);
			const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(result.plan), {});
			await execute(signal, compileClipCompositionCommand({
				sourcePath, outputPath, startSec: 0, endSec: clipEndSec, source, plan: result.plan, targetId: "v",
				cutPlan: null, audio, encoder: { preset: "veryfast", crf: "18" }, assets: { subtitlePath: null },
			}));
			// No picture past the source's end, whatever the window asked for.
			expect(await videoEndOf(outputPath, signal)).toBeLessThanOrEqual(Math.min(clipEndSec, 10) + 1 / 15 + 0.001);
			const validated = validateRenderOutput({
				path: outputPath,
				expected: compositionOutputExpectation({ plan: result.plan, targetId: "v", source, audio }),
				workerProcess: worker,
				signal,
			});
			if (clipEndSec > 10) {
				const error = await validated.then(() => null, (failure) => failure);
				expect(error?.diagnosticCodes).toContain("output_video_duration_mismatch");
			} else {
				await validated;
			}
		});
	}, 60_000);
}

test("the preview proxy of a slow variable-rate tail ends its picture at the source's video end while audio runs on", async () => {
	await worker.withScratchDirectory("narriflow-vfr-tail-proxy-", async (directory) => {
		const signal = new AbortController().signal;
		const { sourcePath, source } = await slowTailFixture(directory, signal);
		const outputPath = join(directory, "proxy.mp4");
		const proxyArgs = buildClipPreviewArgs({
			sourcePath, outputPath, windowStartSec: 7, windowDurationSec: 4, hasAudio: true,
			frameRate: source.videoClock!.constantRate!, variableClock: true, maxHeight: 90,
			gridSeekSec: await gridSeekOf(sourcePath, 7, source.videoClock!.constantRate!, signal),
			x264Preset: "ultrafast", x264Crf: "18", x264Threads: "1",
		});
		await execute(signal, localProxyArgs(proxyArgs));
		const proxy = await worker.inspectMedia({ sourcePath: outputPath, signal, deadlineMs: 30_000 });
		// Proxy time is source time minus the window start (7 s): the picture ends at 3.0, sound at 4.0.
		expect(proxy.facts!.videos[0]!.endTimeSec!).toBeLessThanOrEqual(3 + 1 / 15 + 0.001);
		expect(proxy.facts!.videos[0]!.endTimeSec!).toBeGreaterThanOrEqual(3 - 1 / 15 - 0.001);
		expect(proxy.facts!.audios[0]!.endTimeSec!).toBeGreaterThan(3.9);
	});
}, 60_000);

/**
 * Ticket 29: the camera detector reads the same grid. A range that opens inside
 * a gap keeps the frame before it, so its boundaries sit where those of a
 * from-0 run sit, the midpoint between the last slot of the old shot and the
 * first of the new one, whatever frames the range itself skips.
 */
for (const [label, clipSpec, rangeStarts] of [
	["sparse", variableRateSpecs.find((candidate) => candidate.label === "sparse 2 fps gaps")!, [0.047, 3.503, 3.6, 4.2, 4.45, 4.5, 5.9, 6.2]],
	["burst", variableRateSpecs.find((candidate) => candidate.label === "burst gaps")!, [0.047, 4.903, 4.971, 5.1, 5.19, 6.0]],
	["HEVC B-frame burst", variableRateSpecs.find((candidate) => candidate.label === "burst gaps, HEVC with B-frames after a 1.5 s gap")!, [0.047, 5.8, 6.1, 6.9, 7.1]],
] as const) {
	test(`the camera detector puts ${label} boundaries where a from-0 run does from every range start inside a gap`, async () => {
		await worker.withScratchDirectory("narriflow-camera-vfr-gap-detector-", async (directory) => {
			const signal = new AbortController().signal;
			const sourcePath = join(directory, "source.mp4");
			await execute(signal, clipSpec.sourceArgs(sourcePath));
			const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
			const frameRate = probe.videoClock!.constantRate!;
			const rate = frameRate.numerator / frameRate.denominator;
			const detect = async (startSec: number) =>
				(await sceneCutsOf(sourcePath, probe, { startSec, durationSec: 9.5 - startSec }, signal)).map((time) => time + startSec);
			// Where a from-0 run puts them: halfway between the two slots at each switch.
			const expected = clipSpec.cameraFrames.map((slot) => (slot - 0.5) / rate);
			const fromZero = await detect(0);
			expect(fromZero).toHaveLength(2);
			for (const [index, time] of fromZero.entries()) expect(time).toBeCloseTo(expected[index]!, 4);
			for (const startSec of rangeStarts) {
				const firstSlot = Math.ceil(startSec * rate - 1e-9);
				// A boundary before the range's first slot has no pair of slots to sit between.
				const wanted = fromZero.filter((time) => time > (firstSlot + 0.25) / rate);
				const cuts = await detect(startSec);
				expect({ startSec, cuts: cuts.map((time) => Number(time.toFixed(4))) }).toEqual({ startSec, cuts: wanted.map((time) => Number(time.toFixed(4))) });
			}
		});
	}, 90_000);
}
