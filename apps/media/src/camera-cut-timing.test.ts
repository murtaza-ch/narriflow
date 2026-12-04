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
 * time, so a render that seeks from any origin puts every frame on its own
 * side: the clip's start, a padded analysis start, a trim made after analysis
 * or a kept segment that starts beside the switch.
 */
const frameSec = 1001 / 60000;
const cameraFrames = [313, 389] as const;
const boundaries = cameraFrames.map((frame) => (frame - 0.5) * frameSec);

type Scenario = {
	/** Where the clip starts and how long it plays, in source seconds. */
	startSec: number;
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
const scenarios: Record<string, Scenario> = {
	uncut: { startSec: 4.047, durationSec: 3.2, padded: false },
	inserted: { startSec: 4.047, durationSec: 3.2, padded: false, insertedFrames: 60 },
	deleted: { startSec: 4.047, durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0.3, 0.6)] },
	"deleted-start": { startSec: 4.047, durationSec: 3.2, padded: false, deletedRanges: (c) => [around(c, 0, 0.3)] },
	"repeated-deletions": {
		startSec: 4.047, durationSec: 3.2, padded: false,
		deletedRanges: (c) => [around(c, 0.3, 0.6), around(c, 1.8, 2.1)],
	},
	combined: {
		startSec: 4.047, durationSec: 3.2, padded: false, insertedFrames: 60,
		deletedRanges: (c) => [around(c, 0.3, 0.6)],
	},
	sliver: { startSec: 4.047, durationSec: 3.2, padded: false, sliver: true, deletedRanges: (c) => [around(c, 0.05, 0.3)] },
	// Sol review 04: the analysis starts at the real four-second head padding.
	padded: { startSec: 4.047, durationSec: 3.2, padded: true },
	// The clip is trimmed after analysis, at a start that falls between frames.
	"padded-trimmed": { startSec: 4.047, durationSec: 3.2, padded: true, trim: { startSec: 4.3, endSec: 7.0 } },
	// Kept segments start just after each switch: the render's seek origin is a segment, never the clip.
	"padded-cut": {
		startSec: 4.047, durationSec: 3.2, padded: true,
		deletedRanges: () => [
			{ startSec: 310.5 * frameSec, endSec: 316.5 * frameSec },
			{ startSec: 386.5 * frameSec, endSec: 391.5 * frameSec },
		],
	},
	"padded-cut-inserted": {
		startSec: 4.047, durationSec: 3.2, padded: true, insertedFrames: 60,
		deletedRanges: () => [{ startSec: 310.5 * frameSec, endSec: 316.5 * frameSec }],
	},
};

test.each(Object.keys(scenarios))(
	"native camera cuts and layout switches share every frame (%s)",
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
					deadlineMs: 10_000,
					captureStdout: true,
				});
			const sourcePath = join(directory, "source.mp4");
			const proxyPath = join(directory, "proxy.mp4");
			const outputPath = join(directory, "output.mp4");
			const analysisStartSec = scenario.padded ? 0.047 : scenario.startSec;
			// What the plan renders: the trim if there is one, else the analysed clip.
			const startSec = scenario.trim?.startSec ?? scenario.startSec;
			const endSec = scenario.trim?.endSec ?? scenario.startSec + scenario.durationSec;
			const firstFrame = Math.ceil(startSec / frameSec);
			const endFrame = Math.ceil(endSec / frameSec);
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
				sourcePath,
			]);
			const original = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 120000 });
			const analysisEndSec = scenario.padded ? original.durationSec! : scenario.startSec + scenario.durationSec;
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
			await execute(
				compileClipCompositionCommand({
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
				}),
			);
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
							(index + firstFrame) * frameSec >= range.startSec &&
							(index + firstFrame) * frameSec < range.endSec,
					),
			);
			expect(frameCount).toBe(sourceFrames.length + insertedFrames);
			const output = await worker.inspectMedia({
				sourcePath: outputPath,
				signal,
				deadlineMs: 5000,
			});
			expect(output.hasAudio).toBe(true);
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
	30_000,
);
