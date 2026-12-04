import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	compositionAssetRef,
	planClipComposition,
} from "@narriflow/composition-plan";
import {
	buildClipCutPlan,
	captionPresetSchema,
	editorDocumentSchema,
	studioEditsSchema,
} from "@narriflow/validators";
import {
	bindCompositionPlanAudioInputs,
	compileClipCompositionCommand,
	compileCompositionPlanAudioSchedule,
} from "./composition-ffmpeg-adapter";
import { buildClipPreviewArgs, HTTP_SOURCE_ARGS } from "./tasks/clip-preview";
import { parseRenderConfig } from "./render-config";
import { analyzeLayoutEvidence } from "./layout-evidence";
import { createLayoutEvidenceDetectors } from "./layout-evidence-runtime";
import {
	productionWorkerProcessModule as worker,
	resolveDisplayGeometry,
	type WorkerProcessModule,
} from "./worker-process";

/**
 * One frame clock for camera boundaries. The source switches camera on frames
 * 313 and 389 of a 60000/1001 fps video. Evidence stores each boundary halfway
 * between the old shot's last frame and the new shot's first, in true source
 * time (from the container start, as input `-ss` counts it), so a render that
 * seeks from any origin puts every frame on its own side: the clip's start, a
 * padded analysis start, a trim made after analysis or a kept segment that
 * starts beside the switch. The render must keep the first decoded frame's
 * offset from the seek instead of rebasing it to zero.
 *
 * Each fixture moves that offset: a seek 7 ms and 11 ms past a frame (below and
 * above half a frame, 8.3 ms), and a source whose video starts 22 ms after its
 * audio, with B-frames.
 */
const frameSec = 1001 / 60000;
const cameraFrames = [313, 389] as const;
/** The AAC priming gap in the offset fixture: audio and container start at
 *  4.978, the first video frame at 5.000. */
const OFFSET_VIDEO_START_SEC = 0.022;

type Fixture = {
	label: string;
	/** The clip's start. Its first frame sits `ceil(start / frame) * frame - start` after it. */
	startSec: number;
	/** `-output_ts_offset` of the encoded source, in seconds. */
	outputTsOffset: number;
};

const fixtures: Fixture[] = [
	{ label: "seek below half a frame", startSec: 4.047, outputTsOffset: 0 },
	{ label: "seek above half a frame", startSec: 4.043, outputTsOffset: 0 },
	{ label: "video starts after the container", startSec: 4.047, outputTsOffset: 5 },
];

type Scenario = {
	/** How long the clip plays, from the fixture's start, in source seconds. */
	durationSec: number;
	/** Analysis starts at the clip (unpadded) or at the real padded preview start. */
	padded: boolean;
	deletedRanges?: (clipStartSec: number) => { startSec: number; endSec: number }[];
	insertedFrames?: number;
	/** Frames lost to a leading sliver the plan absorbs. */
	sliver?: boolean;
	/** Moves the clip window after analysis, as a Studio trim does. */
	trim?: { startSec: number; endSec: number };
};

const around = (clipStartSec: number, from: number, to: number) => ({
	startSec: clipStartSec + from,
	endSec: clipStartSec + to,
});
/** Deletions beside a switch are placed from the video's own first frame. */
const scenariosFor = (videoStartSec: number): Record<string, Scenario> => ({
	uncut: { durationSec: 3.2, padded: false },
	inserted: { durationSec: 3.2, padded: false, insertedFrames: 60 },
	deleted: { durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0.3, 0.6)] },
	"deleted-start": { durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0, 0.3)] },
	"repeated-deletions": {
		durationSec: 3.2, padded: false,
		deletedRanges: (c) => [around(c, 0.3, 0.6), around(c, 1.8, 2.1)],
	},
	combined: {
		durationSec: 3.2, padded: false, insertedFrames: 60,
		deletedRanges: (c) => [around(c, 0.3, 0.6)],
	},
	sliver: { durationSec: 3.2, padded: false, sliver: true, deletedRanges: (c) => [around(c, 0.05, 0.3)] },
	// Sol review 04: the analysis starts at the real four-second head padding.
	padded: { durationSec: 3.2, padded: true },
	// The clip is trimmed after analysis, at a start that falls between frames.
	"padded-trimmed": { durationSec: 3.2, padded: true, trim: { startSec: 4.3, endSec: 7.0 } },
	// Kept segments start just after each switch: the render's seek origin is a segment, never the clip.
	"padded-cut": {
		durationSec: 3.2, padded: true,
		deletedRanges: () => [
			{ startSec: videoStartSec + 310.5 * frameSec, endSec: videoStartSec + 316.5 * frameSec },
			{ startSec: videoStartSec + 386.5 * frameSec, endSec: videoStartSec + 391.5 * frameSec },
		],
	},
	"padded-cut-inserted": {
		durationSec: 3.2, padded: true, insertedFrames: 60,
		deletedRanges: () => [{ startSec: videoStartSec + 310.5 * frameSec, endSec: videoStartSec + 316.5 * frameSec }],
	},
});

for (const fixture of fixtures) {
const videoStartSec = fixture.outputTsOffset ? OFFSET_VIDEO_START_SEC : 0;
const scenarios = scenariosFor(videoStartSec);
const boundaries = cameraFrames.map((frame) => videoStartSec + (frame - 0.5) * frameSec);
test.concurrent.each(Object.keys(scenarios))(
	`${fixture.label}: native camera cuts and layout switches share every frame (%s)`,
	async (name) => {
		const scenario = scenarios[name]!;
		await worker.withScratchDirectory(
			"narriflow-camera-clock-",
			async (directory) => {
			const signal = new AbortController().signal;
			const execute = (args: string[]) =>
				worker.execute({
					command: "ffmpeg",
					args: ["-hide_banner", "-loglevel", "error", "-y", ...args],
					signal,
					deadlineMs: 30_000,
					captureStdout: true,
				});
			const sourcePath = join(directory, "source.mp4");
			const proxyPath = join(directory, "proxy.mp4");
			const outputPath = join(directory, "output.mp4");
			const analysisStartSec = scenario.padded ? 0.047 : fixture.startSec;
			// What the plan renders: the trim if there is one, else the analysed clip.
			const startSec = scenario.trim?.startSec ?? fixture.startSec;
			const endSec = scenario.trim?.endSec ?? fixture.startSec + scenario.durationSec;
			const firstFrame = Math.ceil((startSec - videoStartSec) / frameSec);
			const endFrame = Math.ceil((endSec - videoStartSec) / frameSec);
			const deletedRanges = scenario.deletedRanges?.(startSec) ?? [];
			const insertedFrames = scenario.insertedFrames ?? 0;
			const insertionFrame = 60;
			const sceneBlocks = insertedFrames
				? [
						{
							id: "8ab9d330-688f-4574-932c-27ac661245c1",
							schemaVersion: 1,
							anchorSec: insertionFrame * frameSec,
							durationSec: insertedFrames * frameSec,
							content: { kind: "color", color: "#FFFF00" },
							motion: { entrance: "none", exit: "none" },
							templateSnapshot: null,
						},
					]
				: [];
			await execute([
				"-f",
				"lavfi",
				"-i",
				"color=blue:s=320x180:r=60000/1001",
				"-f",
				"lavfi",
				"-i",
				"sine=frequency=440:sample_rate=48000:duration=8",
				"-vf",
				"drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='gte(n,313)'," +
					"drawbox=x=0:y=0:w=107:h=180:c=red:t=fill:enable='between(n,313,388)'," +
					"drawbox=x=213:y=0:w=107:h=180:c=green:t=fill:enable='between(n,313,388)'," +
					"drawbox=x=107:y=0:w=106:h=180:c=blue:t=fill:enable='gte(n,389)'",
				"-frames:v",
				"450",
				"-c:v",
				"libx264",
				"-pix_fmt",
				"yuv420p",
				"-c:a",
				"aac",
				"-shortest",
				...(fixture.outputTsOffset ? ["-output_ts_offset", String(fixture.outputTsOffset)] : []),
				sourcePath,
			]);
			const original = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
			if (fixture.outputTsOffset) {
				// Container and audio start before the video: the clock FFmpeg seeks on.
				const containerStart = original.facts!.format.startTimeSec!;
				expect(original.facts!.videos[0]!.startTimeSec! - containerStart).toBeCloseTo(OFFSET_VIDEO_START_SEC, 3);
			}
			const analysisEndSec = scenario.padded ? original.durationSec! : fixture.startSec + scenario.durationSec;
			const rangeDurationSec = analysisEndSec - analysisStartSec;
			// Reproduce the real bug: a 30fps proxy cannot be the camera-cut clock.
			await execute([
				"-ss",
				String(analysisStartSec),
				"-i",
				sourcePath,
				"-t",
				String(rangeDurationSec),
				"-r",
				"30",
				"-c:v",
				"libx264",
				"-an",
				proxyPath,
			]);
			const face = (cx: number, h: number) => ({
				cx,
				cy: 0.4,
				w: h * 0.75,
				h,
				score: 0.99,
			});
			const [firstCut, secondCut] = boundaries.map((boundary) => boundary - analysisStartSec) as [number, number];
			const samples = Array.from(
				{ length: Math.floor(rangeDurationSec * 4) },
				(_, index) => {
					const t = index / 4;
					return {
						t,
						faces:
							t >= firstCut && t < secondCut
								? [face(0.16, 0.15), face(0.84, 0.15)]
								: [face(0.5, 0.3)],
					};
				},
			);
			const analysisWorker: WorkerProcessModule = {
				inspectMedia: (request) => worker.inspectMedia(request),
				withScratchDirectory: (prefix, work) =>
					worker.withScratchDirectory(prefix, work),
				execute: (request) =>
					request.command === "python3"
						? Promise.resolve({
								exitCode: 0,
								stdout: Buffer.from(
									JSON.stringify(
										request.args[0]!.endsWith("pip_detect.py")
											? { candidates: [], movingPxFrac: null }
											: { samples },
									),
								),
							})
						: worker.execute(request),
			};
			const display = resolveDisplayGeometry(original);
			const evidence = await analyzeLayoutEvidence(
				{
					source: { identity: compositionAssetRef("source", "camera-clock"), width: display.width, height: display.height },
					clip: { id: "camera-clock", utterances: [] },
					// The analysed range is the proxy's window; the clip's trim and cuts are not an input.
					range: { startSec: analysisStartSec, endSec: analysisStartSec + rangeDurationSec },
					segment: { path: proxyPath, durationSec: rangeDurationSec },
					sceneSource: { path: sourcePath },
					pipMotionThreshold: 0.12,
					signal,
					now: Date.now,
					delay: async () => {},
				},
				createLayoutEvidenceDetectors({ workerProcess: analysisWorker, config: parseRenderConfig({ REFRAME_SCENE_THRESHOLD: "0.1" }), signal }),
			);
			if ("state" in evidence) throw new Error(`camera evidence ${evidence.reason}`);
			// True source seconds, halfway between the old shot's last frame and the
			// new shot's first: no first-decoded-frame origin, no millisecond rounding.
			expect(evidence.scenes.map((scene) => scene.subjects.length)).toEqual([1, 2, 1]);
			expect(evidence.scenes[1]!.startSec).toBeCloseTo(boundaries[0]!, 5);
			expect(evidence.scenes[2]!.startSec).toBeCloseTo(boundaries[1]!, 5);
			const sourceIdentity = evidence.sourceIdentity;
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
				source: {
					identity: sourceIdentity,
					kind: "video",
					width: 320,
					height: 180,
				},
				evidence: { layout: evidence },
				assets: { backgroundImage: { state: "missing" } },
				targets: [
					{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 },
				],
			});
			if (result.status === "invalid") throw new Error(result.error.code);
			const cutPlan = buildClipCutPlan(deletedRanges, { startSec, endSec });
			expect(result.plan.editedDurationSec).toBeCloseTo(
				cutPlan.editedDurationSec + insertedFrames * frameSec,
				6,
			);
			const source = await worker.inspectMedia({
				sourcePath,
				signal,
				deadlineMs: 5000,
			});
			const renderArgs = compileClipCompositionCommand({
					sourcePath,
					outputPath,
					startSec,
					endSec,
					source,
					plan: result.plan,
					targetId: "vertical",
					cutPlan,
					audio: bindCompositionPlanAudioInputs(
						compileCompositionPlanAudioSchedule(result.plan),
						{},
					),
					encoder: { preset: "ultrafast", crf: "18" },
					assets: { subtitlePath: null },
				});
			// The render seeks on the container clock and never rebases video to its first frame.
			expect(renderArgs).not.toContain("-copyts");
			expect(renderArgs.slice(renderArgs.indexOf("-ss"), renderArgs.indexOf("-ss") + 2)).toEqual(["-ss", String(startSec)]);
			expect(renderArgs[renderArgs.indexOf("-filter_complex") + 1]).not.toMatch(/\[0:v\]setpts=PTS-STARTPTS/);
			await execute(renderArgs);
			// Decode every output frame. The wide camera must be red/green, and the
			// solo cameras blue. A stale crop exposes black pixels at either cut.
			const decoded = await execute([
				"-i",
				outputPath,
				"-vf",
				"crop=2:160:44:0,scale=2:4:flags=neighbor,format=rgb24",
				"-fps_mode",
				"passthrough",
				"-f",
				"rawvideo",
				"pipe:1",
			]);
			const bytesPerFrame = 24;
			const frameCount = decoded.stdout.length / bytesPerFrame;
			// Source frames the render keeps, as offsets from the first frame at or after the clip start.
			const sourceFrames = Array.from(
				{ length: endFrame - firstFrame },
				(_, index) => index,
			).filter(
				(index) =>
					!(scenario.sliver && index < 3) &&
					!deletedRanges.some(
						(range) =>
							videoStartSec + (index + firstFrame) * frameSec >= range.startSec &&
							videoStartSec + (index + firstFrame) * frameSec < range.endSec,
					),
			);
			expect(frameCount).toBe(sourceFrames.length + insertedFrames);
			const output = await worker.inspectMedia({
				sourcePath: outputPath,
				signal,
				deadlineMs: 5000,
			});
			expect(output.hasAudio).toBe(true);
			// Output starts at its own zero, picture and sound together: no lead-in
			// black or held frame (the frame count and the first frame's crop above).
			expect(Math.abs(output.facts!.videos[0]!.startTimeSec!)).toBeLessThan(0.001);
			expect(Math.abs(output.facts!.audios[0]!.startTimeSec!)).toBeLessThan(0.001);
			expect(
				Math.abs(output.durationSec! - result.plan.editedDurationSec),
			).toBeLessThan(0.05);
			const incorrectFrames: number[] = [];
			for (let frame = 0; frame < frameCount; frame += 1) {
				if (
					insertedFrames &&
					frame >= insertionFrame &&
					frame < insertionFrame + insertedFrames
				) {
					const rgb = [
						...decoded.stdout.subarray(
							frame * bytesPerFrame,
							frame * bytesPerFrame + 3,
						),
					];
					if (rgb[0]! < 200 || rgb[1]! < 200 || rgb[2]! > 60)
						incorrectFrames.push(frame);
					continue;
				}
				const sourceFrame =
					sourceFrames[
						frame -
							(insertedFrames && frame >= insertionFrame ? insertedFrames : 0)
					]! + firstFrame;
				const wide =
					sourceFrame >= cameraFrames[0]! && sourceFrame < cameraFrames[1]!;
				for (const [offset, channel] of [
					[0, wide ? 0 : 2],
					[12, wide ? 1 : 2],
				]) {
					const rgb = [
						...decoded.stdout.subarray(
							frame * bytesPerFrame + offset!,
							frame * bytesPerFrame + offset! + 3,
						),
					];
					if (
						rgb[channel!]! <
						Math.max(...rgb.filter((_, index) => index !== channel)) + 40
					)
						incorrectFrames.push(frame);
				}
			}
			expect([...new Set(incorrectFrames)]).toEqual([]);
		},
		);
	},
	60_000,
);
}

/**
 * A variable-rate source: a 30 fps clock with every fifth frame missing (index
 * mod 5 is 3), so the average is 23.976 fps and the render normalizes the clock
 * to that rate. The camera switches on frame `switchFrame` and 75 frames later.
 * Each boundary is halfway between the frames that exist beside it, so a
 * missing frame next to a switch moves the midpoint by half a frame without
 * changing which frames belong to which camera. Every output slot must show the
 * native frame nearest in time and carry that frame's own camera crop; a slot
 * that repeats the frame before a missing one under the next camera's crop is
 * the defect (a black or wrong-colour frame).
 *
 * `switchFrame` 150 has both neighbours; 152 loses the frame after the switch's
 * first (153); 153 is itself missing; 154 loses the frame just before it (153).
 * The seeks spread across one output slot (41.7 ms) so every phase of the grid
 * meets each switch, and include 4.011 (first frame 22 ms in, past half a slot)
 * and 4.020 (review 09's reproducer, frames 26 and 86).
 */
const slotSec = 1001 / 24000;
const variableRateSeeks = [4.011, 4.02, ...Array.from({ length: 8 }, (_, index) => 4 + (index * slotSec) / 8)];

/** The boundary between the last present frame before `switchFrame` and the
 *  first present one at or after it, in seconds (frames 30 per second). */
function variableRateBoundary(switchFrame: number): number {
	const present = (frame: number) => frame % 5 !== 3;
	let before = switchFrame - 1;
	while (!present(before)) before -= 1;
	let after = switchFrame;
	while (!present(after)) after += 1;
	return (before + after) / 2 / 30;
}

/** The variable-rate fixture's encode arguments: blue until `firstSwitch`, then
 *  red/green side panels on black (two people) until `secondSwitch`, then a
 *  blue centre panel on black. Frames whose index mod 5 is 3 are dropped. */
function variableRateSourceArgs(firstSwitch: number, secondSwitch: number, sourcePath: string): string[] {
	return [
		"-f", "lavfi", "-i", "color=blue:s=320x180:r=30",
		"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=10",
		"-vf",
		`drawbox=x=0:y=0:w=iw:h=ih:c=black:t=fill:enable='gte(n,${firstSwitch})',` +
			`drawbox=x=0:y=0:w=107:h=180:c=red:t=fill:enable='between(n,${firstSwitch},${secondSwitch - 1})',` +
			`drawbox=x=213:y=0:w=107:h=180:c=green:t=fill:enable='between(n,${firstSwitch},${secondSwitch - 1})',` +
			`drawbox=x=107:y=0:w=106:h=180:c=blue:t=fill:enable='gte(n,${secondSwitch})',` +
			"select='not(eq(mod(n,5),3))'",
		"-frames:v", "240",
		"-fps_mode", "vfr",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
		sourcePath,
	];
}

async function renderVariableRateSwitch(switchFrame: number) {
	await worker.withScratchDirectory("narriflow-camera-vfr-", async (directory) => {
		const signal = new AbortController().signal;
		const execute = (args: string[]) =>
			worker.execute({
				command: "ffmpeg",
				args: ["-hide_banner", "-loglevel", "error", "-y", ...args],
				signal,
				deadlineMs: 30_000,
				captureStdout: true,
			});
		const sourcePath = join(directory, "source.mp4");
		const proxyPath = join(directory, "proxy.mp4");
		const [firstSwitch, secondSwitch] = [switchFrame, switchFrame + 75];
		const boundaries = [variableRateBoundary(firstSwitch), variableRateBoundary(secondSwitch)];
		await execute(variableRateSourceArgs(firstSwitch, secondSwitch, sourcePath));
		const original = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
		expect(original.videoClock?.constantRate).toEqual({ numerator: 24000, denominator: 1001 });
		const analysisStartSec = 0.047;
		const rangeDurationSec = original.durationSec! - analysisStartSec;
		await execute(["-ss", String(analysisStartSec), "-i", sourcePath, "-t", String(rangeDurationSec), "-r", "30", "-c:v", "libx264", "-an", proxyPath]);
		const face = (cx: number, h: number) => ({ cx, cy: 0.4, w: h * 0.75, h, score: 0.99 });
		const samples = Array.from({ length: Math.floor(rangeDurationSec * 4) }, (_, index) => {
			const t = index / 4;
			const wide = t >= boundaries[0]! - analysisStartSec && t < boundaries[1]! - analysisStartSec;
			return { t, faces: wide ? [face(0.16, 0.15), face(0.84, 0.15)] : [face(0.5, 0.3)] };
		});
		const analysisWorker: WorkerProcessModule = {
			inspectMedia: (request) => worker.inspectMedia(request),
			withScratchDirectory: (prefix, work) => worker.withScratchDirectory(prefix, work),
			execute: (request) =>
				request.command === "python3"
					? Promise.resolve({
							exitCode: 0,
							stdout: Buffer.from(JSON.stringify(request.args[0]!.endsWith("pip_detect.py") ? { candidates: [], movingPxFrac: null } : { samples })),
						})
					: worker.execute(request),
		};
		const display = resolveDisplayGeometry(original);
		const evidence = await analyzeLayoutEvidence(
			{
				source: { identity: compositionAssetRef("source", "camera-vfr"), width: display.width, height: display.height },
				clip: { id: "camera-vfr", utterances: [] },
				range: { startSec: analysisStartSec, endSec: analysisStartSec + rangeDurationSec },
				segment: { path: proxyPath, durationSec: rangeDurationSec },
				sceneSource: { path: sourcePath },
				pipMotionThreshold: 0.12,
				signal,
				now: Date.now,
				delay: async () => {},
			},
			createLayoutEvidenceDetectors({ workerProcess: analysisWorker, config: parseRenderConfig({ REFRAME_SCENE_THRESHOLD: "0.1" }), signal }),
		);
		if ("state" in evidence) throw new Error(`camera evidence ${evidence.reason}`);
		expect(evidence.scenes.map((scene) => scene.subjects.length)).toEqual([1, 2, 1]);
		// Midpoints of the frames that exist: a missing frame beside a switch does not move which frames belong to it.
		expect(evidence.scenes[1]!.startSec).toBeCloseTo(boundaries[0]!, 4);
		expect(evidence.scenes[2]!.startSec).toBeCloseTo(boundaries[1]!, 4);
		const source = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 5000 });
		const incorrect: string[] = [];
		for (const startSec of variableRateSeeks) {
			const endSec = startSec + 3.9;
			const outputPath = join(directory, `output-${startSec}.mp4`);
			const result = planClipComposition({
				document: editorDocumentSchema.parse({
					version: 1,
					clipStartSec: startSec,
					clipEndSec: endSec,
					captionPreset: captionPresetSchema.parse({ visible: false }),
					transcriptSlice: [],
					studioEdits: studioEditsSchema.parse({}),
					brollUrl: null,
					deletedRanges: [],
					sceneBlocks: [],
				}),
				source: { identity: evidence.sourceIdentity, kind: "video", width: 320, height: 180 },
				evidence: { layout: evidence },
				assets: { backgroundImage: { state: "missing" } },
				targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
			});
			if (result.status === "invalid") throw new Error(result.error.code);
			await execute(
				compileClipCompositionCommand({
					sourcePath,
					outputPath,
					startSec,
					endSec,
					source,
					plan: result.plan,
					targetId: "vertical",
					cutPlan: buildClipCutPlan([], { startSec, endSec }),
					audio: bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(result.plan), {}),
					encoder: { preset: "ultrafast", crf: "18" },
					assets: { subtitlePath: null },
				}),
			);
			const decoded = await execute(["-i", outputPath, "-vf", "crop=2:160:44:0,scale=2:4:flags=neighbor,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
			const bytesPerFrame = 24;
			const frameCount = decoded.stdout.length / bytesPerFrame;
			// 24000/1001 fps slots counted from the seek: slot i shows source time start + i * slot.
			expect(Math.abs(frameCount - 3.9 / slotSec)).toBeLessThanOrEqual(1);
			for (let frame = 0; frame < frameCount; frame += 1) {
				const sourceSec = startSec + frame * slotSec;
				const wide = sourceSec >= boundaries[0]! && sourceSec < boundaries[1]!;
				for (const [offset, channel] of [[0, wide ? 0 : 2], [12, wide ? 1 : 2]]) {
					const rgb = [...decoded.stdout.subarray(frame * bytesPerFrame + offset!, frame * bytesPerFrame + offset! + 3)];
					if (rgb[channel!]! < Math.max(...rgb.filter((_, index) => index !== channel)) + 40) incorrect.push(`seek ${startSec} frame ${frame}`);
				}
			}
		}
		expect([...new Set(incorrect)]).toEqual([]);
	});
}

for (const [label, switchFrame] of [
	["both frames beside the switch exist", 150],
	["a frame is missing after the switch's first", 152],
	["the switch's own frame is missing", 153],
	["a frame is missing just before the switch", 154],
] as const) {
	test(`native camera cuts survive a variable-rate source on the seek clock: ${label}`, () => renderVariableRateSwitch(switchFrame), 120_000);
}

/**
 * The Studio preview proxy re-grids the same variable-rate source with the
 * same rule, from its own window start, so its frame at proxy time t is the one
 * a camera boundary assigns it: before the first switch the plain blue frame,
 * between the switches the wide shot (red on the left), after the second the
 * solo frame (black on the left). Studio reads the boundaries on that clock.
 */
test("the preview proxy lands on the same side of every variable-rate camera boundary", async () => {
	await worker.withScratchDirectory("narriflow-camera-vfr-proxy-", async (directory) => {
		const signal = new AbortController().signal;
		const execute = (args: string[]) =>
			worker.execute({ command: "ffmpeg", args: ["-hide_banner", "-loglevel", "error", "-y", ...args], signal, deadlineMs: 30_000, captureStdout: true });
		const sourcePath = join(directory, "source.mp4");
		const switches = [154, 229] as const;
		const boundaries = switches.map(variableRateBoundary);
		await execute(variableRateSourceArgs(...switches, sourcePath));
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
					maxHeight: 180,
					x264Preset: "ultrafast",
					x264Crf: "18",
					x264Threads: "1",
				});
			const httpArgs = HTTP_SOURCE_ARGS.length;
			const inputStart = proxyArgs.indexOf(HTTP_SOURCE_ARGS[0]!);
			await execute([...proxyArgs.slice(0, inputStart), ...proxyArgs.slice(inputStart + httpArgs)]);
			const decoded = await execute(["-i", outputPath, "-vf", "crop=2:2:2:90,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]);
			const frames = decoded.stdout.length / 12;
			expect(Math.abs(frames - 3.9 / slotSec)).toBeLessThanOrEqual(1);
			const wrong: number[] = [];
			for (let frame = 0; frame < frames; frame += 1) {
				const sourceSec = windowStartSec + frame * slotSec;
				const rgb = [...decoded.stdout.subarray(frame * 12, frame * 12 + 3)];
				const channel = sourceSec < boundaries[0]! ? 2 : sourceSec < boundaries[1]! ? 0 : -1;
				const ok = channel < 0 ? Math.max(...rgb) < 60 : rgb[channel]! > Math.max(...rgb.filter((_, index) => index !== channel)) + 40;
				if (!ok) wrong.push(frame);
			}
			expect(wrong).toEqual([]);
		}
	});
}, 60_000);
