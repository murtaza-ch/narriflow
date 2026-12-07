import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compositionAssetRef, MEDIA_OVERLAY_PARITY_FIXTURE as fixture, planClipComposition, type ClipCompositionPlan, type CompositionMediaOverlayVisualLayer } from "@narriflow/composition-plan";
import { animatedFrameIndexAt, compositionUsFromSeconds, openAnimatedImage, outputFrameTimeUs } from "@narriflow/composition-plan/animated-image";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { type AnimatedFrameSequence, prepareAnimatedSequences } from "./animated-image-frames";
import { redBlueLimeGif } from "./animated-image.fixtures";
import {
	compositionFrameRate,
	bindCompositionPlanAudioInputs,
	compileClipCompositionCommand,
	compileCompositionPlanAudioSchedule,
	type ClipCompositionCommandInput,
} from "./composition-ffmpeg-adapter";
import type { WorkerMediaInspection } from "./worker-process";

const IMAGE = "visual_asset:parity-image";
const VIDEO = "visual_asset:parity-video";
const GIF = "visual_asset:parity-gif";
const files = { [IMAGE]: { path: "/tmp/overlay.png", orientation: 6 }, [VIDEO]: { path: "/tmp/overlay.mp4" }, [GIF]: { path: "/tmp/overlay.gif" } };
const videoSource: WorkerMediaInspection = { hasVideo: true, hasAudio: true, hasVisualStream: true, width: 1920, height: 1080, durationSec: 30, fps: 30 };
const ntscSource: WorkerMediaInspection = {
	...videoSource,
	videoClock: { baseRate: { numerator: 30000, denominator: 1001 }, averageRate: { numerator: 30000, denominator: 1001 }, variable: true, packetsSampled: 100, constantRate: { numerator: 30000, denominator: 1001 }, reason: "variable-timestamps" },
};
/** An ordinary constant-rate NTSC source: no normalised clock, a rounded `fps`, the exact rate only in its facts. */
const cfrNtscSource: WorkerMediaInspection = {
	...videoSource,
	fps: 29.97,
	facts: { videos: [{ rFrameRate: { numerator: 30000, denominator: 1001 } }], audios: [] } as unknown as WorkerMediaInspection["facts"],
};
const audioSource: WorkerMediaInspection = { hasVideo: false, hasAudio: true, hasVisualStream: false, width: 0, height: 0, durationSec: 30, fps: 30 };

let work: string;
let gifPath: string;
beforeAll(async () => {
	work = await mkdtemp(join(tmpdir(), "narriflow-composition-animated-"));
	gifPath = join(work, "overlay.gif");
	await writeFile(gifPath, redBlueLimeGif());
});
afterAll(() => rm(work, { recursive: true, force: true }));

function planFor(targetId: string, options: { source?: "video" | "audio"; extra?: Record<string, unknown>; assets?: Record<string, unknown>; mediaOverlays?: readonly unknown[] } = {}): ClipCompositionPlan {
	const document = editorDocumentSchema.parse({
		...fixture.document,
		studioEdits: studioEditsSchema.parse({ ...fixture.document.studioEdits, mediaOverlays: options.mediaOverlays ?? fixture.document.studioEdits.mediaOverlays, ...options.extra }),
	});
	const result = planClipComposition({
		document,
		source: options.source === "audio" ? { identity: "audio:key", kind: "audio", width: 0, height: 0 } : fixture.source,
		evidence: options.source === "audio" ? { layout: null } : fixture.evidence,
		assets: { ...fixture.assets, ...options.assets } as never,
		targets: fixture.targets.filter((target) => target.id === targetId).map((target) => ({ ...target })),
	});
	if (result.status === "invalid") throw new Error(result.error.code);
	return result.plan;
}

const gifLayers = (plan: ClipCompositionPlan, targetId: string) =>
	plan.targets
		.find((target) => target.id === targetId)!
		.visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay" && layer.mediaKind === "animated-image");

async function sequencesFor(plan: ClipCompositionPlan, targetId: string, source: WorkerMediaInspection, dir: string): Promise<Record<string, AnimatedFrameSequence>> {
	const prepared = await prepareAnimatedSequences({
		workDir: dir,
		gifs: new Map([[GIF, gifPath]]),
		requests: gifLayers(plan, targetId).map((layer) => ({ id: layer.id, sourceRef: layer.sourceRef, activeStartSec: layer.activeRange.startSec, activeEndSec: layer.activeRange.endSec, sourceStartSec: layer.sourceStartSec })),
		frameRate: compositionFrameRate(source),
	});
	return Object.fromEntries(prepared);
}

function compile(plan: ClipCompositionPlan, targetId: string, input: Partial<ClipCompositionCommandInput> & { assets?: Partial<ClipCompositionCommandInput["assets"]> }) {
	const { assets, audio, ...rest } = input;
	return compileClipCompositionCommand({
		sourcePath: "/tmp/source.mp4",
		outputPath: "/tmp/output.mp4",
		startSec: 0,
		endSec: 10,
		source: videoSource,
		plan,
		targetId,
		audio: audio ?? bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {}),
		encoder: { preset: "veryfast", crf: "21" },
		assets: { subtitlePath: null, ...assets },
		...rest,
	});
}

const graph = (args: readonly string[]) => args[args.indexOf("-filter_complex") + 1]!;
const inputs = (args: readonly string[]) => args.flatMap((arg, index) => (arg === "-i" ? [args[index + 1]!] : []));
/** Every `-framerate <rate> -i <pattern>` pair, in argument order. */
const sequenceInputs = (args: readonly string[]) => args.flatMap((arg, index) => (arg === "-framerate" ? [{ rate: args[index + 1]!, pattern: args[index + 3]!, before: args[index - 1] }] : []));
const link = (pattern: string, index: number) => pattern.replace("%06d", String(index).padStart(6, "0"));
const frameOf = async (pattern: string, index: number) => Number((await readlink(link(pattern, index))).match(/f_(\d+)\.png$/)![1]);

describe("the sequence rate is the delivered rate", () => {
	test("a constant-rate NTSC source schedules on 30000/1001, not its rounded fps", () => {
		expect(compositionFrameRate(cfrNtscSource)).toEqual({ numerator: 30000, denominator: 1001 });
	});

	test("a phase that puts a GIF frame boundary between the rounded and the delivered clock picks the delivered frame", async () => {
		// Sol's reproduction: frame 30 is 1,001,000 us on the delivered clock and 1,001,001 us on 29970/1000. With a
		// 18,999 us phase the media time is 99,999 us (red) versus 100,000 us (blue) on the 230 ms loop.
		const info = openAnimatedImage(await readFile(gifPath)).info;
		const [sequence] = (
			await prepareAnimatedSequences({
				workDir: join(work, "delivered-rate"),
				gifs: new Map([[GIF, gifPath]]),
				requests: [{ id: "overlay", sourceRef: GIF, activeStartSec: 0, activeEndSec: 2, sourceStartSec: 0.018999 }],
				frameRate: compositionFrameRate(cfrNtscSource),
			})
		).values();
		const deliveredUs = outputFrameTimeUs({ numerator: 30000, denominator: 1001 }, 30) + 18_999;
		const roundedUs = outputFrameTimeUs({ numerator: 29970, denominator: 1000 }, 30) + 18_999;
		expect(animatedFrameIndexAt(info, roundedUs)).not.toBe(animatedFrameIndexAt(info, deliveredUs));
		expect(await frameOf(sequence!.pattern, 30 - sequence!.firstOutputFrame)).toBe(animatedFrameIndexAt(info, deliveredUs));
	});
});

describe.each(fixture.targets.map((target) => [target.aspectRatio, target.id] as const))("the parity fixture's animated overlay on %s", (_ratio, targetId) => {
	test("link j shows the frame the preview's own call picks, at every rate", async () => {
		const info = openAnimatedImage(await readFile(gifPath)).info;
		for (const [name, source] of [["cfr", videoSource], ["ntsc", ntscSource], ["cfr-ntsc", cfrNtscSource]] as const) {
			const plan = planFor(targetId);
			const sequences = await sequencesFor(plan, targetId, source, join(work, `parity-${targetId}-${name}`));
			const args = compile(plan, targetId, { source, assets: { mediaOverlays: files, mediaOverlaySequences: sequences } });
			const layers = gifLayers(plan, targetId);
			const read = sequenceInputs(args);
			expect(read).toHaveLength(layers.length);
			const frameRate = compositionFrameRate(source);
			for (const [index, layer] of layers.entries()) {
				const sequence = sequences[layer.id]!;
				expect(read[index]!.rate).toBe(`${frameRate.numerator}/${frameRate.denominator}`);
				expect(read[index]!.pattern).toBe(sequence.pattern);
				expect(sequence.frameCount).toBeGreaterThan(0);
				for (let j = 0; j < sequence.frameCount; j += 1) {
					const mediaUs = compositionUsFromSeconds(layer.sourceStartSec) + outputFrameTimeUs(frameRate, sequence.firstOutputFrame + j) - compositionUsFromSeconds(layer.activeRange.startSec);
					expect(await frameOf(sequence.pattern, j)).toBe(animatedFrameIndexAt(info, mediaUs));
				}
				// The first link is the first output frame at or after the slice's start; the one before it is not.
				expect(outputFrameTimeUs(frameRate, sequence.firstOutputFrame)).toBeGreaterThanOrEqual(compositionUsFromSeconds(layer.activeRange.startSec));
				expect(outputFrameTimeUs(frameRate, sequence.firstOutputFrame - 1)).toBeLessThan(compositionUsFromSeconds(layer.activeRange.startSec));
			}
		}
	});

	test("the Scene Block slices the animation in two; the second resumes in phase at the first one's end", async () => {
		const plan = planFor(targetId);
		const [first, second] = gifLayers(plan, targetId);
		expect(first && second).toBeTruthy();
		const sequences = await sequencesFor(plan, targetId, videoSource, join(work, `phase-${targetId}`));
		const info = openAnimatedImage(await readFile(gifPath)).info;
		// The scene adds no media time: the second slice's media time at its start is the first's at its end.
		const mediaAtFirstEndUs = compositionUsFromSeconds(first!.sourceStartSec) + compositionUsFromSeconds(first!.activeRange.endSec) - compositionUsFromSeconds(first!.activeRange.startSec);
		expect(compositionUsFromSeconds(second!.sourceStartSec)).toBe(mediaAtFirstEndUs);
		// The second slice starts on the grid (5 s = output frame 150), so its first link is that very frame.
		expect(sequences[second!.id]!.firstOutputFrame).toBe(150);
		expect(await frameOf(sequences[second!.id]!.pattern, 0)).toBe(animatedFrameIndexAt(info, mediaAtFirstEndUs));
	});

	test("the chain and overlay are the stage's, per slice, with no loop and no GIF in any argument", async () => {
		const plan = planFor(targetId);
		const sequences = await sequencesFor(plan, targetId, videoSource, join(work, `chain-${targetId}`));
		const args = compile(plan, targetId, { assets: { mediaOverlays: files, mediaOverlaySequences: sequences } });
		const text = graph(args);
		const list = inputs(args);
		expect(list.filter((path) => path === "/tmp/overlay.png")).toHaveLength(2);
		expect(args.join(" ")).not.toMatch(/\.gif|-loop|-stream_loop/);
		for (const layer of gifLayers(plan, targetId)) {
			const sequence = sequences[layer.id]!;
			const input = list.indexOf(sequence.pattern);
			const { crop, size, box, source } = layer.geometry;
			const full = crop.x === 0 && crop.y === 0 && crop.width === source.width && crop.height === source.height;
			const cropped = full ? "" : `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1,`;
			expect(text).toContain(`[${input}:v]format=rgba,settb=AVTB,setpts=(N+${sequence.firstOutputFrame}-0.5)*1/30/TB,${cropped}scale=${size.width}:${size.height}:flags=lanczos`);
			expect(text).toContain(`overlay=${box.x}:${box.y}:enable='gte(t,${layer.activeRange.startSec})*lt(t,${layer.activeRange.endSec})':eof_action=repeat`);
		}
	});
});

describe("each builder with one animated overlay plus a logo and music", () => {
	const music = { music: { blocks: [{ id: "bed", url: "https://example.com/music.wav", startSec: 0, volume: 20 }], ducking: true } };
	const logo = { filePath: "/tmp/logo.png", ref: "logo:brand", position: "top-right" as const, opacity: 80, scalePct: 12 };
	const assets = {
		logo: { state: "available", ref: "logo:brand", settings: { enabled: true, position: "top-right", opacity: 80, scalePct: 12, center: null } },
		music: { bed: { state: "available", ref: "music:bed", durationSec: 30 } },
	};
	const onlyGif = (document = fixture.document.studioEdits.mediaOverlays.slice(2)) => document;

	for (const builder of ["single", "broll", "audiogram"] as const) {
		test(`the ${builder} builder: source, logo, the sequence, then music; the rate is the builder's own`, async () => {
			const audioOnly = builder === "audiogram";
			const source = audioOnly ? audioSource : videoSource;
			const plan = planFor("vertical", {
				source: audioOnly ? "audio" : "video",
				mediaOverlays: onlyGif(),
				extra: music,
				assets: { ...assets, ...(builder === "broll" ? { broll: { state: "available", placements: [{ id: "cutaway", ref: "broll:clip", startSec: 0.5, endSec: 1.5 }] } } : {}) },
			});
			const sequences = await sequencesFor(plan, "vertical", source, join(work, `builder-${builder}`));
			const layers = gifLayers(plan, "vertical");
			expect(layers).toHaveLength(2);
			const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), { music: [{ id: "bed", sourceRef: "music:bed", path: "/tmp/music.wav" }] });
			const args = compile(plan, "vertical", {
				source,
				audio,
				assets: { logo, mediaOverlays: { [GIF]: files[GIF] }, mediaOverlaySequences: sequences, ...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) },
			});
			const list = inputs(args);
			const lead = builder === "broll" ? ["/tmp/source.mp4", "/tmp/broll.mp4"] : ["/tmp/source.mp4"];
			expect(list).toEqual([...lead, "/tmp/logo.png", sequences[layers[0]!.id]!.pattern, sequences[layers[1]!.id]!.pattern, "/tmp/music.wav"]);
			const text = graph(args);
			const first = lead.length + 1;
			for (const [offset, layer] of layers.entries()) {
				expect(text).toContain(`[${first + offset}:v]format=rgba,settb=AVTB,setpts=(N+${sequences[layer.id]!.firstOutputFrame}-0.5)*1/${audioOnly ? 25 : 30}/TB`);
			}
			expect(text).toContain(`[${first + 2}:a]`);
			expect(args.slice(args.indexOf("-framerate"), args.indexOf("-framerate") + 2)).toEqual(["-framerate", `${audioOnly ? 25 : 30}/1`]);
			// The music still loops; the animation never does.
			expect(args[args.indexOf("/tmp/music.wav") - 3]).toBe("-stream_loop");
			expect(args.filter((arg) => arg === "-loop")).toEqual([]);
		});
	}

	test("a slice with no frame in its range makes no input and no stage, and the other slice's input keeps counting from the first free index", async () => {
		const plan = planFor("vertical", { mediaOverlays: onlyGif() });
		const sequences = await sequencesFor(plan, "vertical", videoSource, join(work, "frameless"));
		const [first, second] = gifLayers(plan, "vertical");
		const frameless = { ...sequences, [first!.id]: { pattern: "", frameRate: { numerator: 30, denominator: 1 }, firstOutputFrame: 33, frameCount: 0 } };
		const args = compile(plan, "vertical", { assets: { mediaOverlays: { [GIF]: files[GIF] }, mediaOverlaySequences: frameless } });
		expect(inputs(args)).toEqual(["/tmp/source.mp4", sequences[second!.id]!.pattern]);
		expect(graph(args).match(/composition_media_overlay_\d+\]overlay=/g)).toHaveLength(1);
		expect(graph(args)).toContain(`[1:v]format=rgba,settb=AVTB,setpts=(N+${sequences[second!.id]!.firstOutputFrame}-0.5)`);
	});

	test("an animated asset the snapshot dropped makes no layer, no input and no stage", () => {
		const key = Object.keys(fixture.assets.mediaOverlays).at(-1)!;
		const plan = planFor("vertical", { mediaOverlays: onlyGif(), assets: { mediaOverlays: { ...fixture.assets.mediaOverlays, [key]: { state: "missing" } } } });
		expect(plan.notices.filter((notice) => notice.code === "media_overlay_unavailable")).toHaveLength(1);
		const args = compile(plan, "vertical", {});
		expect(inputs(args)).toEqual(["/tmp/source.mp4"]);
		expect(graph(args)).not.toContain("media_overlay");
	});
});

describe("an animated image as a Scene Block", () => {
	const imageId = "141b738e-f106-4da1-b670-8b71ff7f0a58";
	const fingerprint = "a".repeat(64);
	const sceneRef = compositionAssetRef("visual_asset", `${imageId}:${fingerprint}`);
	const stillId = "241b738e-f106-4da1-b670-8b71ff7f0a58";
	const stillRef = compositionAssetRef("visual_asset", `${stillId}:${fingerprint}`);

	function scenePlan(source: "video" | "audio", extra: Record<string, unknown> = {}) {
		const block = (id: string, anchorSec: number, asset: string) => ({
			id,
			schemaVersion: 1,
			anchorSec,
			durationSec: 1,
			content: { kind: "image", asset: { kind: "visual_asset", id: asset, fingerprint }, fit: "contain", backgroundColor: "#223344" },
			motion: { entrance: "none", exit: "none" },
			templateSnapshot: null,
		});
		const result = planClipComposition({
			document: editorDocumentSchema.parse({
				version: 1,
				clipStartSec: 0,
				clipEndSec: 6,
				captionPreset: captionPresetSchema.parse({ visible: false }),
				transcriptSlice: [],
				studioEdits: studioEditsSchema.parse({}),
				brollUrl: null,
				deletedRanges: [],
				sceneBlocks: [block("a3196d76-b71d-4b93-8812-7435b9e17faf", 1, imageId), block("b3196d76-b71d-4b93-8812-7435b9e17faf", 4, stillId)],
			}),
			source: source === "audio" ? { identity: "audio:key", kind: "audio", width: 0, height: 0 } : { identity: "source:key", kind: "video", width: 1920, height: 1080 },
			evidence: { layout: null },
			assets: { backgroundImage: { state: "missing" }, ...extra },
			targets: [{ id: "variant-1", aspectRatio: "9:16", width: 1080, height: 1920 }],
		});
		if (result.status === "invalid") throw new Error(result.error.code);
		return result.plan;
	}

	for (const builder of ["single", "broll", "audiogram"] as const) {
		test(`the ${builder} builder reads the GIF scene as a sequence of one link per output frame and keeps -loop 1 for the still`, async () => {
			const audioOnly = builder === "audiogram";
			const source = audioOnly ? audioSource : videoSource;
			const plan = scenePlan(audioOnly ? "audio" : "video", builder === "broll" ? { broll: { state: "available", placements: [{ id: "cutaway", ref: "broll:clip", startSec: 0.2, endSec: 0.8 }] } } : {});
			const scene = plan.targets[0]!.scenes.find((candidate) => candidate.layers.some((layer) => layer.kind === "inserted-scene"))!;
			const lengthSec = scene.endSec - scene.startSec;
			const prepared = await prepareAnimatedSequences({
				workDir: join(work, `scene-${builder}`),
				gifs: new Map([[sceneRef, gifPath]]),
				requests: [{ id: "scene", sourceRef: sceneRef, activeStartSec: 0, activeEndSec: lengthSec, sourceStartSec: 0 }],
				frameRate: compositionFrameRate(source),
			});
			const sequence = prepared.get("scene")!;
			const frames = Math.ceil(lengthSec * (audioOnly ? 25 : 30));
			expect(sequence).toMatchObject({ firstOutputFrame: 0, frameCount: frames });
			const info = openAnimatedImage(await readFile(gifPath)).info;
			for (let j = 0; j < frames; j += 1) {
				expect(await frameOf(sequence.pattern, j)).toBe(animatedFrameIndexAt(info, outputFrameTimeUs(compositionFrameRate(source), j)));
			}
			const args = compile(plan, "variant-1", {
				source,
				assets: {
					scenes: {
						[sceneRef]: { path: "/tmp/scene.gif", kind: "image", hasAudio: false, sequence },
						[stillRef]: { path: "/tmp/still.png", kind: "image", hasAudio: false },
					},
					...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}),
				},
			});
			const text = args.join(" ");
			const rate = `${audioOnly ? 25 : 30}/1`;
			expect(text).toContain(`-framerate ${rate} -i ${sequence.pattern}`);
			expect(text).toContain("-loop 1 -i /tmp/still.png");
			expect(text).not.toContain("/tmp/scene.gif");
			expect(args.filter((arg) => arg === "-loop")).toHaveLength(1);
			// The scene's own chain follows unchanged.
			const gifInput = inputs(args).indexOf(sequence.pattern);
			expect(graph(args)).toContain(`[${gifInput}:v]trim=duration=${lengthSec.toFixed(3)},setpts=PTS-STARTPTS`);
		});
	}

	test("an animated scene asset with no frame sequence is read like any other: the caller decides", () => {
		const plan = scenePlan("video");
		const args = compile(plan, "variant-1", { assets: { scenes: { [sceneRef]: { path: "/tmp/scene.png", kind: "image", hasAudio: false }, [stillRef]: { path: "/tmp/still.png", kind: "image", hasAudio: false } } } });
		expect(args.join(" ")).toContain("-loop 1 -i /tmp/scene.png");
	});
});
