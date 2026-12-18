import { expect, test } from "bun:test";
import { join } from "node:path";
import { planClipComposition } from "@narriflow/composition-plan";
import {
	buildClipCutPlan,
	captionPresetSchema,
	clipLayoutEvidenceSchema,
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

/** Renders the clip over the given evidence scenes and returns what the output validator decoded. */
async function renderClip(input: {
	directory: string;
	name: string;
	sourcePath: string;
	deletedRanges: readonly { startSec: number; endSec: number }[];
	/** The evidence scenes' boundaries, and each scene's faces by index. */
	boundaries: readonly number[];
	subjects: (sceneIndex: number) => ReturnType<typeof face>[];
	signal: AbortSignal;
}) {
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
	const result = planClipComposition({
		document: editorDocumentSchema.parse({
			version: 1,
			clipStartSec: CLIP.startSec,
			clipEndSec: CLIP.endSec,
			captionPreset: captionPresetSchema.parse({ visible: false }),
			transcriptSlice: [],
			studioEdits: studioEditsSchema.parse({}),
			brollUrl: null,
			deletedRanges: input.deletedRanges,
		}),
		source: { identity: SOURCE_IDENTITY, kind: "video", width: 320, height: 180 },
		evidence: { layout: evidence },
		assets: { backgroundImage: { state: "missing" } },
		targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
	});
	if (result.status === "invalid") throw new Error(result.error.code);
	const plan = result.plan;
	const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {});
	await worker.execute({
		command: "ffmpeg",
		args: [
			"-hide_banner", "-loglevel", "error",
			...compileClipCompositionCommand({
				sourcePath: input.sourcePath,
				outputPath,
				startSec: CLIP.startSec,
				endSec: CLIP.endSec,
				source,
				plan,
				targetId: "vertical",
				cutPlan: buildClipCutPlan(input.deletedRanges, CLIP),
				audio,
				encoder: { preset: "veryfast", crf: "30" },
				assets: { subtitlePath: null },
			}),
		],
		signal: input.signal,
		deadlineMs: 60_000,
	});
	const validated = await validateRenderOutput({
		path: outputPath,
		expected: compositionOutputExpectation({ plan, targetId: "vertical", source, audio }),
		workerProcess: worker,
		signal: input.signal,
	});
	return { layouts: plan.targets[0]!.scenes.map((scene) => scene.layout?.kind), picture: validated.decoded.video };
}

test.concurrent.each(Object.keys(cases))("a cut clip keeps the same frame clock in one scene or many (%s)", async (name) => {
	const deletedRanges = cases[name as keyof typeof cases];
	await worker.withScratchDirectory("narriflow-cut-scene-clock-", async (directory) => {
		const signal = new AbortController().signal;
		const sourcePath = join(directory, "source.mp4");
		await worker.execute({
			command: "ffmpeg",
			args: [
				"-hide_banner", "-loglevel", "error", "-y",
				"-f", "lavfi", "-i", `testsrc2=s=320x180:r=30000/1001:d=${CLIP.endSec + 1}`,
				"-f", "lavfi", "-i", `sine=f=440:r=44100:d=${CLIP.endSec + 1}`,
				"-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-c:a", "aac", "-ac", "2", sourcePath,
			],
			signal,
			deadlineMs: 60_000,
		});
		const render = { directory, sourcePath, deletedRanges, signal };
		// Each validates on its own: the scenes render is the one that failed.
		const [scenes, whole] = await Promise.all([
			renderClip({
				...render,
				name: "scenes",
				boundaries: SCENE_BOUNDARIES,
				subjects: (index) => (index % 2 ? [face("left", 0.25), face("right", 0.75)] : [face("solo", 0.5)]),
			}),
			renderClip({
				...render,
				name: "whole",
				boundaries: [SCENE_BOUNDARIES[0]!, SCENE_BOUNDARIES.at(-1)!],
				subjects: () => [face("solo", 0.5)],
			}),
		]);
		expect(scenes.layouts.length).toBeGreaterThan(5);
		expect(new Set(scenes.layouts)).toEqual(new Set(["fill", "split"]));
		expect(whole.layouts).toEqual(["fill"]);
		// The cuts' fractions leave one more frame slot than kept frames; one held frame fills it either way.
		expect(scenes.picture).toEqual(whole.picture);
		expect(scenes.picture.frames).toBe(Math.round((CLIP.endSec - CLIP.startSec - deletedRanges.reduce((sum, range) => sum + range.endSec - range.startSec, 0)) / FRAME_SEC));
	});
}, 60_000);
