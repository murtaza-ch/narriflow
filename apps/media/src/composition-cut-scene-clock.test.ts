import { expect, test } from "bun:test";
import { join } from "node:path";
import { planClipComposition } from "@narriflow/composition-plan";
import {
	buildClipCutPlan,
	captionPresetSchema,
	clipLayoutEvidenceSchema,
	DEFAULT_BACKGROUND_LOOK,
	editorDocumentSchema,
	studioEditsSchema,
} from "@narriflow/validators";
import {
	bindCompositionPlanAudioInputs,
	compileClipCompositionCommand,
	compileCompositionPlanAudioSchedule,
} from "./composition-ffmpeg-adapter";
import { compositionOutputExpectation, validateRenderOutput } from "./render-output-validation";
import { productionWorkerProcessModule as worker } from "./worker-process";
import { executeFfmpegForTest } from "./ffmpeg-test-retry";

/**
 * A cut clip laid out in several camera scenes keeps the cut audio's length.
 *
 * The timings are a shared-dev render that failed validation three times
 * (2026-12-18): a 30000/1001 source whose video starts at 0.033 s, the clip
 * 5091.824–5136.124 s with three deletions (43.75 s edited, 1311.19 frame
 * slots) and nine Layout Evidence scenes. The kept segments hold 823 + 180 +
 * 208 + 99 = 1310 frames; the first sits 0.87 of a frame after the clip start,
 * so the encoder holds it to fill the timeline, as it does for a one-scene
 * clip. When each scene restarted at its first frame, that fraction was lost
 * and the picture ended 1.2 frames short (`output_video_duration_mismatch`).
 *
 * The source here runs on the same frame phase, shifted to start near zero.
 * Each scene alternates one face and two, so the layout switches at every
 * scene boundary. The second case adds a deletion across a camera switch, so
 * a cut joins two scenes at their shared edge.
 *
 * An image backdrop and a Scene Block keep the same clock: the image is drawn
 * over the scene's own frames, and a Scene Block's sequence is laid out on the
 * edited clock like the camera scenes.
 */
const FRAME_SEC = 1001 / 30000;
/** Real source time of synthetic time 0: 0.033 s + 152 370 frames, whole milliseconds. */
const ORIGIN_SEC = 5084.112;
const shift = (sec: number) => Number((sec - ORIGIN_SEC).toFixed(6));
const SCENE_BOUNDARIES = [
	5087.824, 5089.433983, 5095.339883, 5098.07595, 5103.98185, 5106.517716,
	5108.352883, 5117.628816, 5122.133316, 5140.124,
].map(shift);
const CLIP = { startSec: shift(5091.824), endSec: shift(5136.124) };
const DELETIONS = [
	[5119.294, 5119.434],
	[5125.434, 5125.664],
	[5132.614, 5132.794],
].map(([startSec, endSec]) => ({ startSec: shift(startSec!), endSec: shift(endSec!) }));
const SOURCE_IDENTITY = "source:cut-scene-clock";

const face = (id: string, cx: number) => ({ id, cx, cy: 0.4, h: 0.3, presence: 1, speechShare: null, track: [] });

const cases = {
	"the failed render": DELETIONS,
	"a cut across a camera switch": [
		...DELETIONS,
		{ startSec: shift(5108.2), endSec: shift(5108.47) },
	].sort((left, right) => left.startSec - right.startSec),
};

/** A colour Scene Block of the given edited anchor and length. */
const sceneBlock = (anchorSec: number, durationSec: number) => ({
	id: "8ab9d330-688f-4574-932c-27ac661245c1",
	schemaVersion: 1,
	anchorSec,
	durationSec,
	content: { kind: "color", color: "#FFFF00" },
	motion: { entrance: "none", exit: "none" },
	templateSnapshot: null,
});

/** The backdrop image's colour, as the JPEG decodes it. */
const IMAGE_RGB = [11, 122, 66];

/** Renders the clip over the given evidence scenes and returns what the output validator decoded. */
async function renderClip(input: {
	directory: string;
	name: string;
	sourcePath: string;
	clip?: { startSec: number; endSec: number };
	deletedRanges: readonly { startSec: number; endSec: number }[];
	/** The evidence scenes' boundaries, and each scene's faces by index. */
	boundaries: readonly number[];
	subjects: (sceneIndex: number) => ReturnType<typeof face>[];
	/** A padded backdrop look on every scene, or on the last scene only. */
	backdrop?: { style: "image" | "blur"; imagePath: string; lastSceneOnly: boolean };
	sceneBlocks?: readonly ReturnType<typeof sceneBlock>[];
	signal: AbortSignal;
}) {
	const clip = input.clip ?? CLIP;
	const outputPath = join(input.directory, `${input.name}.mp4`);
	const source = await worker.inspectMedia({ sourcePath: input.sourcePath, signal: input.signal, deadlineMs: 30_000 });
	const evidence = clipLayoutEvidenceSchema.parse({
		version: 2,
		engine: "scene-evidence-v3",
		sourceIdentity: SOURCE_IDENTITY,
		analyzedAtISO: "2026-12-18T17:58:39.412Z",
		rangeStartSec: input.boundaries[0],
		rangeEndSec: input.boundaries.at(-1),
		sourceWidth: 320,
		sourceHeight: 180,
		facecam: null,
		contentMotion: "static",
		scenes: input.boundaries.slice(1).map((endSec, index) => ({
			startSec: input.boundaries[index],
			endSec,
			group: false,
			facecam: false,
			subjects: input.subjects(index),
			dividers: [],
		})),
	});
	const planFrom = (lookStartSec: number | null) => {
		const result = planClipComposition({
			document: editorDocumentSchema.parse({
				version: 1,
				clipStartSec: clip.startSec,
				clipEndSec: clip.endSec,
				captionPreset: captionPresetSchema.parse({ visible: false }),
				transcriptSlice: [],
				studioEdits: studioEditsSchema.parse({
					background: {
						imageUrl: input.backdrop?.style === "image" ? "https://example.com/background.jpg" : null,
						scenes:
							input.backdrop && lookStartSec !== null
								? [
										{
											id: "backdrop",
											aspectRatio: "9:16",
											...DEFAULT_BACKGROUND_LOOK,
											style: input.backdrop.style,
											paddingPct: 5,
											startSec: lookStartSec,
											endSec: 1000,
										},
									]
								: [],
					},
				}),
				brollUrl: null,
				deletedRanges: input.deletedRanges,
				sceneBlocks: input.sceneBlocks ?? [],
			}),
			source: { identity: SOURCE_IDENTITY, kind: "video", width: 320, height: 180 },
			evidence: { layout: evidence },
			assets: {
				backgroundImage:
					input.backdrop?.style === "image"
						? { state: "available", ref: "background:image" }
						: { state: "missing" },
			},
			targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
		});
		if (result.status === "invalid") throw new Error(result.error.code);
		return result.plan;
	};
	// The look of the last scene only starts where that scene starts on the edited clock.
	const plan = planFrom(input.backdrop?.lastSceneOnly ? planFrom(null).targets[0]!.scenes.at(-1)!.startSec : 0);
	const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {});
	await executeFfmpegForTest(() => worker.execute({
		command: "ffmpeg",
		args: [
			"-hide_banner", "-loglevel", "error",
			...compileClipCompositionCommand({
				sourcePath: input.sourcePath,
				outputPath,
				startSec: clip.startSec,
				endSec: clip.endSec,
				source,
				plan,
				targetId: "vertical",
				cutPlan: buildClipCutPlan(input.deletedRanges, clip),
				audio,
				encoder: { preset: "veryfast", crf: "30" },
				assets: {
					subtitlePath: null,
					...(input.backdrop?.style === "image"
						? { background: { mode: "image" as const, color: "#123456", imagePath: input.backdrop.imagePath } }
						: {}),
				},
			}),
		],
		signal: input.signal,
		deadlineMs: 60_000,
	}));
	const validated = await validateRenderOutput({
		path: outputPath,
		expected: compositionOutputExpectation({ plan, targetId: "vertical", source, audio }),
		workerProcess: worker,
		signal: input.signal,
	});
	const scenes = plan.targets[0]!.scenes;
	return {
		outputPath,
		editedDurationSec: plan.editedDurationSec,
		layouts: scenes.map((scene) => scene.layout?.kind),
		backdrops: scenes.map((scene) => scene.layers.find((layer) => layer.kind === "background")?.fill.kind ?? null),
		picture: validated.decoded.video,
	};
}

/** Each decoded frame's timestamp, size and checksum. */
async function frameChecksums(path: string, signal: AbortSignal) {
	const result = await worker.execute({
		command: "ffmpeg",
		args: ["-hide_banner", "-loglevel", "error", "-i", path, "-map", "0:v", "-f", "framemd5", "-"],
		signal,
		deadlineMs: 60_000,
		captureStdout: true,
	});
	return result.stdout.toString("utf8").split("\n").filter((line) => line && !line.startsWith("#"));
}

/** The decoded RGB of the top-left pixel, in the padding, of the first and last frames. The crop is 2×2 because chroma is subsampled. */
async function cornerColors(path: string, signal: AbortSignal) {
	const result = await worker.execute({
		command: "ffmpeg",
		args: ["-hide_banner", "-loglevel", "error", "-i", path, "-vf", "crop=2:2:0:0,format=rgb24", "-f", "rawvideo", "-"],
		signal,
		deadlineMs: 60_000,
		captureStdout: true,
	});
	return [[...result.stdout.subarray(0, 3)], [...result.stdout.subarray(-12, -9)]];
}

/** A 29.97 fps source and a one-frame backdrop image in the scratch directory. */
async function writeSources(directory: string, signal: AbortSignal) {
	const sourcePath = join(directory, "source.mp4");
	const imagePath = join(directory, "background.jpg");
	await Promise.all([
		worker.execute({
			command: "ffmpeg",
			args: [
				"-hide_banner", "-loglevel", "error", "-y",
				"-f", "lavfi", "-i", `testsrc2=s=320x180:r=30000/1001:d=${CLIP.endSec + 1}`,
				"-f", "lavfi", "-i", `sine=f=440:r=44100:d=${CLIP.endSec + 1}`,
				"-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-c:a", "aac", "-ac", "2", sourcePath,
			],
			signal,
			deadlineMs: 60_000,
		}),
		worker.execute({
			command: "ffmpeg",
			args: ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0x0B7A42:s=400x300", "-frames:v", "1", imagePath],
			signal,
			deadlineMs: 60_000,
		}),
	]);
	return { sourcePath, imagePath };
}

const alternating = (index: number) => (index % 2 ? [face("left", 0.25), face("right", 0.75)] : [face("solo", 0.5)]);
const WHOLE = [SCENE_BOUNDARIES[0]!, SCENE_BOUNDARIES.at(-1)!];
const slots = (durationSec: number) => Math.round(durationSec / FRAME_SEC);

test.concurrent.each(Object.keys(cases))("a cut clip keeps the same frame clock in one scene or many (%s)", async (name) => {
	const deletedRanges = cases[name as keyof typeof cases];
	await worker.withScratchDirectory("narriflow-cut-scene-clock-", async (directory) => {
		const signal = new AbortController().signal;
		const { sourcePath } = await writeSources(directory, signal);
		const render = { directory, sourcePath, deletedRanges, signal };
		// Each validates on its own: the scenes render is the one that failed.
		const [scenes, sameCrop, whole, split] = await Promise.all([
			renderClip({ ...render, name: "scenes", boundaries: SCENE_BOUNDARIES, subjects: alternating }),
			// Every scene frames the same face, so each shows the same crop as the one scene does.
			renderClip({ ...render, name: "same-crop", boundaries: SCENE_BOUNDARIES, subjects: () => [face("solo", 0.5)] }),
			renderClip({ ...render, name: "whole", boundaries: WHOLE, subjects: () => [face("solo", 0.5)] }),
			// One scene that is not a static full-canvas crop.
			renderClip({ ...render, name: "split", boundaries: WHOLE, subjects: () => [face("left", 0.25), face("right", 0.75)] }),
		]);
		expect(scenes.layouts.length).toBeGreaterThan(5);
		expect(new Set(scenes.layouts)).toEqual(new Set(["fill", "split"]));
		expect(sameCrop.layouts).toEqual(scenes.layouts.map(() => "fill"));
		expect(whole.layouts).toEqual(["fill"]);
		expect(split.layouts).toEqual(["split"]);
		// The cuts' fractions leave one more frame slot than kept frames; one held frame fills it either way.
		const expectedFrames = slots(CLIP.endSec - CLIP.startSec - deletedRanges.reduce((sum, range) => sum + range.endSec - range.startSec, 0));
		expect(whole.picture.frames).toBe(expectedFrames);
		for (const render of [scenes, sameCrop, split]) expect(render.picture).toEqual(whole.picture);
		// Same crops, same frames: the scene joins hold, drop and time nothing differently.
		const [sameCropFrames, wholeFrames] = await Promise.all([
			frameChecksums(sameCrop.outputPath, signal),
			frameChecksums(whole.outputPath, signal),
		]);
		expect(wholeFrames).toHaveLength(expectedFrames);
		expect(sameCropFrames).toEqual(wholeFrames);
	});
}, 60_000);

test.concurrent("an image backdrop keeps the source frame clock", async () => {
	await worker.withScratchDirectory("narriflow-image-backdrop-clock-", async (directory) => {
		const signal = new AbortController().signal;
		const { sourcePath, imagePath } = await writeSources(directory, signal);
		const render = { directory, sourcePath, signal };
		// An uncut clip whose first frame sits 0.75 of a frame after its start: 22.3 s, 668.3 frame slots.
		const uncut = { ...render, clip: { startSec: 1.71, endSec: 24.01 }, deletedRanges: [], boundaries: [0, 30], subjects: () => [face("solo", 0.5)] };
		// The failed cut render with an image on its last camera scene only.
		const cut = { ...render, deletedRanges: DELETIONS, boundaries: SCENE_BOUNDARIES, subjects: alternating };
		const [uncutImage, uncutBlur, cutImage, cutBlur] = await Promise.all([
			renderClip({ ...uncut, name: "uncut-image", backdrop: { style: "image", imagePath, lastSceneOnly: false } }),
			renderClip({ ...uncut, name: "uncut-blur", backdrop: { style: "blur", imagePath, lastSceneOnly: false } }),
			renderClip({ ...cut, name: "cut-image", backdrop: { style: "image", imagePath, lastSceneOnly: true } }),
			renderClip({ ...cut, name: "cut-blur", backdrop: { style: "blur", imagePath, lastSceneOnly: true } }),
		]);
		expect(uncutImage.backdrops).toEqual(["image"]);
		expect(cutImage.backdrops.length).toBeGreaterThan(5);
		expect(cutImage.backdrops.at(-1)).toBe("image");
		expect(cutImage.backdrops.slice(0, -1).every((fill) => fill !== "image")).toBe(true);
		// The image is a backdrop like any other: it holds the frames a blur backdrop holds.
		expect(uncutImage.picture).toEqual(uncutBlur.picture);
		expect(uncutImage.picture.frames).toBe(slots(22.3));
		expect(cutImage.picture).toEqual(cutBlur.picture);
		expect(cutImage.picture.frames).toBe(slots(cutImage.editedDurationSec));
		// The image shows in the padding from the first frame to the last.
		for (const pixel of await cornerColors(uncutImage.outputPath, signal))
			expect(Math.max(...pixel.map((channel, index) => Math.abs(channel - IMAGE_RGB[index]!)))).toBeLessThanOrEqual(12);
	});
}, 60_000);

test.concurrent.each([
	["at the start", [sceneBlock(0, 1.5)]],
	["between scenes", [sceneBlock(10, 1.234)]],
] as const)("a cut clip with a Scene Block %s keeps the cut audio's length", async (_name, sceneBlocks) => {
	await worker.withScratchDirectory("narriflow-cut-scene-block-clock-", async (directory) => {
		const signal = new AbortController().signal;
		const { sourcePath } = await writeSources(directory, signal);
		const render = { directory, sourcePath, signal, deletedRanges: DELETIONS, sceneBlocks };
		const [scenes, whole] = await Promise.all([
			renderClip({ ...render, name: "scenes", boundaries: SCENE_BOUNDARIES, subjects: alternating }),
			renderClip({ ...render, name: "whole", boundaries: WHOLE, subjects: () => [face("solo", 0.5)] }),
		]);
		expect(scenes.layouts.filter((layout) => layout === undefined)).toHaveLength(1);
		expect(scenes.picture).toEqual(whole.picture);
		expect(whole.picture.frames).toBe(slots(whole.editedDurationSec));
	});
}, 60_000);

/**
 * RenderGroup 526239ea (2026-12-21): a 24000/1001 source whose video starts
 * 0.041 s after its audio, the clip 445.74–474.93 s with one deletion
 * 456.35–456.76 s (28.78 s edited, 690.0 frame slots). The first kept frame
 * sits 0.91 of a frame after the clip start and the deletion removes 10 frames
 * for 9.83 frames of time, so the kept frames sat 1.03 frames behind the sound
 * after the cut: under FFmpeg's 1.1-frame sync threshold and over the
 * validator's one frame. Every attempt delivered 689 frames.
 *
 * Shifted by 10560 frames (440.44 s) to start near zero, on the same phase.
 */
test.concurrent("the incident's cut clip fills every frame slot of its edited length", async () => {
	await worker.withScratchDirectory("narriflow-cut-frame-grid-", async (directory) => {
		const signal = new AbortController().signal;
		const sourcePath = join(directory, "source.mp4");
		await worker.execute({
			command: "ffmpeg",
			args: [
				"-hide_banner", "-loglevel", "error", "-y",
				"-itsoffset", "0.041", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24000/1001:d=36",
				"-f", "lavfi", "-i", "sine=f=440:r=48000:d=36",
				"-c:v", "libx264", "-preset", "ultrafast", "-g", "24", "-c:a", "aac", "-ac", "2", sourcePath,
			],
			signal,
			deadlineMs: 60_000,
		});
		const render = {
			directory,
			sourcePath,
			signal,
			clip: { startSec: 5.3, endSec: 34.49 },
			deletedRanges: [{ startSec: 15.91, endSec: 16.32 }],
			boundaries: [0, 36],
		};
		// Each validates on its own: the static crop is the incident's path, the split one goes through the scene graph.
		const [whole, split] = await Promise.all([
			renderClip({ ...render, name: "whole", subjects: () => [face("solo", 0.5)] }),
			renderClip({ ...render, name: "split", subjects: () => [face("left", 0.25), face("right", 0.75)] }),
		]);
		expect(whole.layouts).toEqual(["fill"]);
		expect(split.layouts).toEqual(["split"]);
		for (const render of [whole, split]) {
			expect(render.picture.frames).toBe(690);
			expect(render.picture.durationSec).toBeCloseTo(28.77875, 6);
		}
	});
}, 60_000);

/**
 * The cut picture's frame grid rule (`cutFrameGridChain`), frame by frame. A
 * 24000/1001 source whose every frame shows its own index in its luma (16 + 8 ×
 * (index mod 25)) is cut five times, each deletion a fraction of a frame
 * longer or shorter than whole frames. Each kept frame takes the output slot
 * nearest its edited time, the later of two in one slot wins, an empty slot
 * repeats the frame before it, and the picture has round(edited × rate) slots.
 * The clip starts 0.2 and 0.7 of a frame before a source frame, so the first
 * kept frame lands on slot 0 or slot 1; the one-scene static crop and the
 * multi-scene graph give the same frames.
 */
const GRID_FRAME_SEC = 1001 / 24000;
const GRID_SOURCE_SEC = 20;
/** Clip-relative deletions: 9.83, 5.51, 8.87, 4.32 and 6.95 frames long. */
const GRID_DELETIONS = [
	[1.5, 1.91],
	[4.1, 4.33],
	[7.3, 7.67],
	[10.2, 10.38],
	[13.6, 13.89],
] as const;
const GRID_CLIP_SEC = 16;

/** The source frames a cut keeps, each with its edited time. */
function keptFrames(clip: { startSec: number; endSec: number }, deletedRanges: readonly { startSec: number; endSec: number }[]) {
	const cutPlan = buildClipCutPlan(deletedRanges, clip);
	return cutPlan.segments.map((segment) => {
		const frames: { index: number; editedSec: number }[] = [];
		for (let index = Math.ceil(segment.sourceStartSec / GRID_FRAME_SEC - 1e-9); index * GRID_FRAME_SEC < segment.sourceEndSec - 1e-9; index += 1)
			frames.push({ index, editedSec: index * GRID_FRAME_SEC - segment.sourceStartSec + segment.editedStartSec });
		return frames;
	});
}

/** Each decoded frame's index code, read from a 2×2 patch's luma plane (4 of its 6 yuv420p bytes). */
async function frameCodes(path: string, signal: AbortSignal) {
	const result = await worker.execute({
		command: "ffmpeg",
		args: ["-hide_banner", "-loglevel", "error", "-i", path, "-vf", "crop=2:2:10:10", "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-f", "rawvideo", "-"],
		signal,
		deadlineMs: 60_000,
		captureStdout: true,
	});
	return Array.from({ length: result.stdout.length / 6 }, (_, frame) => {
		const luma = [...result.stdout.subarray(frame * 6, frame * 6 + 4)].reduce((sum, value) => sum + value, 0) / 4;
		return Math.round((luma - 16) / 8);
	});
}

test.concurrent.each([
	["0.2 of a frame", 48.8],
	["0.7 of a frame", 48.3],
] as const)("a cut picture sits on the frame grid within half a frame of its sound, its first frame %s after the clip start", async (_name, startFrame) => {
	await worker.withScratchDirectory("narriflow-cut-frame-grid-av-", async (directory) => {
		const signal = new AbortController().signal;
		const sourcePath = join(directory, "source.mp4");
		await worker.execute({
			command: "ffmpeg",
			args: [
				"-hide_banner", "-loglevel", "error", "-y",
				"-f", "lavfi", "-i", `color=c=black:s=320x180:r=24000/1001:d=${GRID_SOURCE_SEC},geq=lum='16+8*mod(N\\,25)':cb=128:cr=128`,
				"-f", "lavfi", "-i", `sine=f=440:r=48000:d=${GRID_SOURCE_SEC}`,
				"-c:v", "libx264", "-preset", "ultrafast", "-crf", "1", "-g", "24", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2", sourcePath,
			],
			signal,
			deadlineMs: 60_000,
		});
		const startSec = Number((startFrame * GRID_FRAME_SEC).toFixed(6));
		const clip = { startSec, endSec: startSec + GRID_CLIP_SEC };
		const deletedRanges = GRID_DELETIONS.map(([from, to]) => ({ startSec: startSec + from, endSec: startSec + to }));
		const segments = keptFrames(clip, deletedRanges);
		const kept = segments.flat();
		// No kept frame sits near a rounding tie, where the rule's slot is the test's float noise.
		for (const frame of kept) expect(Math.abs(((frame.editedSec / GRID_FRAME_SEC) % 1) - 0.5)).toBeGreaterThan(0.01);
		const editedSec = GRID_CLIP_SEC - GRID_DELETIONS.reduce((sum, [from, to]) => sum + to - from, 0);
		const slotCount = Math.round(editedSec / GRID_FRAME_SEC);
		// The rule: slot s shows the last kept frame whose nearest slot is at or before s, or the first frame.
		const expected = Array.from({ length: slotCount }, (_, slot) => kept.findLast((frame) => Math.round(frame.editedSec / GRID_FRAME_SEC) <= slot)?.index ?? kept[0]!.index);
		const render = { directory, sourcePath, signal, clip, deletedRanges };
		// Camera scenes switch halfway between frames, as Layout Evidence stores them.
		const boundaries = [0, ...[90, 160, 230, 300, 370, 440].map((frame) => (frame - 0.5) * GRID_FRAME_SEC), GRID_SOURCE_SEC];
		const [whole, scenes] = await Promise.all([
			renderClip({ ...render, name: "whole", boundaries: [0, GRID_SOURCE_SEC], subjects: () => [face("solo", 0.5)] }),
			renderClip({ ...render, name: "scenes", boundaries, subjects: alternating }),
		]);
		expect(whole.layouts).toEqual(["fill"]);
		expect(new Set(scenes.layouts)).toEqual(new Set(["fill", "split"]));
		for (const render of [whole, scenes]) {
			expect(render.picture.frames).toBe(slotCount);
			// Recover each slot's absolute source index from its code: the picture only moves forward, by under 25 frames.
			const codes = await frameCodes(render.outputPath, signal);
			const shown: number[] = [];
			for (const code of codes) {
				const previous = shown.at(-1) ?? Math.round(startFrame) - 1;
				shown.push(previous + ((code - (previous % 25) + 25) % 25));
			}
			expect(shown).toEqual(expected);
			const keptIndexes = new Set(kept.map((frame) => frame.index));
			expect(shown.every((index) => keptIndexes.has(index))).toBe(true);
			const holds = shown.filter((index, slot) => slot > 0 && index === shown[slot - 1]).length;
			const drops = kept.filter((frame) => !shown.includes(frame.index)).length;
			expect(holds - drops).toBe(slotCount - kept.length);
			for (const segment of segments) {
				// Picture against sound at the slot each frame is placed in, the nearest of the slots it shows in: at most half a
				// frame. A late first frame also fills slot 0 before its own slot, as a held frame fills the slot after its own.
				const offsets = segment.flatMap((frame) => {
					const placed = shown.flatMap((index, slot) => (index === frame.index ? [frame.editedSec / GRID_FRAME_SEC - slot] : []));
					return placed.length ? [Math.min(...placed.map(Math.abs))] : [];
				});
				expect(Math.max(...offsets)).toBeLessThanOrEqual(0.5);
			}
		}
	});
}, 60_000);
