import { describe, expect, test } from "bun:test";
import { MEDIA_OVERLAY_PARITY_FIXTURE as fixture, planClipComposition, type ClipCompositionPlan, type CompositionMediaOverlayVisualLayer } from "@narriflow/composition-plan";
import { buildClipCutPlan, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import {
	bindCompositionPlanAudioInputs,
	compileClipCompositionCommand,
	compileCompositionPlanAudioSchedule,
	MIXED_AUDIO_FILTER,
	type ClipCompositionCommandInput,
	type HdrColor,
} from "./composition-ffmpeg-adapter";
import type { WorkerMediaInspection } from "./worker-process";

const IMAGE = "visual_asset:parity-image";
const VIDEO = "visual_asset:parity-video";
const files = { [IMAGE]: { path: "/tmp/overlay.png", orientation: 6 }, [VIDEO]: { path: "/tmp/overlay.mp4" } };
const videoSource: WorkerMediaInspection = { hasVideo: true, hasAudio: true, hasVisualStream: true, width: 1920, height: 1080, durationSec: 30, fps: 30 };

/** The shared fixture without its animated image (`composition-animated-image.test.ts` draws that). */
function planFor(
	targetId: string,
	options: { withoutGif?: boolean; extra?: Record<string, unknown>; assets?: Record<string, unknown>; mediaOverlays?: readonly unknown[]; source?: "video" | "audio" } = {},
): ClipCompositionPlan {
	const overlays = options.mediaOverlays ?? (options.withoutGif === false ? fixture.document.studioEdits.mediaOverlays : fixture.document.studioEdits.mediaOverlays.slice(0, 2));
	const document = editorDocumentSchema.parse({
		...fixture.document,
		studioEdits: studioEditsSchema.parse({ ...fixture.document.studioEdits, mediaOverlays: overlays, ...options.extra }),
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

function compile(plan: ClipCompositionPlan, targetId: string, input: Partial<ClipCompositionCommandInput> & { assets?: Partial<ClipCompositionCommandInput["assets"]> } = {}) {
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
		assets: assets ? { subtitlePath: null, ...assets } : { subtitlePath: null, mediaOverlays: files },
		...rest,
	});
}

const inputs = (args: readonly string[]) => args.flatMap((arg, index) => (arg === "-i" ? [args[index + 1]!] : []));
const graph = (args: readonly string[]) => args[args.indexOf("-filter_complex") + 1]!;
const overlayLayers = (plan: ClipCompositionPlan, targetId: string) =>
	plan.targets.find((target) => target.id === targetId)!.visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");

describe.each(fixture.targets.map((target) => [target.aspectRatio, target.id] as const))("the parity fixture on %s", (_ratio, targetId) => {
	const plan = planFor(targetId);
	const layers = overlayLayers(plan, targetId);
	const args = compile(plan, targetId);
	const text = graph(args);

	test("the Scene Block slices the still and the video into one input each", () => {
		expect(layers.map((layer) => [layer.overlayId.slice(-1), layer.id.split(":").at(-1)])).toEqual([["1", "0"], ["1", "1"], ["2", "0"], ["2", "1"]]);
		expect(inputs(args)).toEqual(["/tmp/source.mp4", "/tmp/overlay.png", "/tmp/overlay.png", "/tmp/overlay.mp4", "/tmp/overlay.mp4"]);
	});

	test("every number in the graph is the plan layer's geometry", () => {
		for (const [index, layer] of layers.entries()) {
			const { crop, size, box, source } = layer.geometry;
			const input = index + 1;
			const range = `gte(t,${layer.activeRange.startSec})*lt(t,${layer.activeRange.endSec})`;
			const part = text.split(";").find((candidate) => candidate.startsWith(`[${input}:v]`))!;
			const full = crop.x === 0 && crop.y === 0 && crop.width === source.width && crop.height === source.height;
			if (full) expect(part).not.toContain("crop=");
			else expect(part).toContain(`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`);
			expect(part).toContain(`scale=${size.width}:${size.height}:flags=lanczos`);
			if (layer.mediaKind === "video") expect(part).toContain(`scale=${source.width}:${source.height}:flags=lanczos,setsar=1`);
			expect(text).toContain(`overlay=${box.x}:${box.y}:enable='${range}'`);
		}
	});

	test("a slice reads media from its own offset, the second resuming where the first stopped", () => {
		const video = layers.filter((layer) => layer.mediaKind === "video");
		// The overlay runs from base 2 s with an in-point of 3.5 s; the Scene Block at 4 s adds no media time.
		expect(video.map((layer) => layer.sourceStartSec)).toEqual([3.5, 5.5]);
		for (const layer of video) {
			const length = layer.activeRange.endSec - layer.activeRange.startSec;
			expect(args.join(" ")).toContain(`-ss ${layer.sourceStartSec} -t ${length} -an -i /tmp/overlay.mp4`);
		}
		expect(args.join(" ")).toContain("-noautorotate -i /tmp/overlay.png");
	});

	test("the still turns upright by its EXIF orientation before anything else", () => {
		expect(text).toContain("[1:v]transpose=clock,format=rgba,crop=");
	});

	test("the rotated still gets a transparent fill, the video none", () => {
		const still = layers[0]!;
		expect(text).toContain(`rotate=a=0.52359878:ow=${still.geometry.box.width}:oh=${still.geometry.box.height}:c=black@0:bilinear=1`);
		expect(text.match(/rotate=/g)).toHaveLength(2);
		expect(text.match(/eof_action=pass/g)).toHaveLength(2);
	});

	test("the overlays add no audio and leave the output's duration, rate and audio exactly as without them", () => {
		const bare = compile(planFor(targetId, { mediaOverlays: [] }), targetId, { assets: { mediaOverlays: undefined } });
		const tail = (value: readonly string[]) => value.slice(value.indexOf("-map"));
		expect(tail(args)).toEqual(tail(bare));
		expect(args.filter((arg) => arg === "-an")).toHaveLength(2);
		expect(text).not.toMatch(/amix|\[[1-4]:a/);
	});
});

describe("stacking", () => {
	test("an overlay is drawn over the scenes and under the text, the captions and the logo", () => {
		const plan = planFor("vertical", {
			extra: { textLayers: [{ id: "hook", text: "Hook", startSec: 1, endSec: 4 }] },
			assets: { logo: { state: "available", ref: "logo:brand", settings: { enabled: true, position: "top-right", opacity: 80, scalePct: 12, center: null } } },
		});
		const args = compile(plan, "vertical", { assets: { textAssPath: "/tmp/text.ass", mediaOverlays: files, logo: { filePath: "/tmp/logo.png", ref: "logo:brand", position: "top-right", opacity: 80, scalePct: 12 } } });
		const text = graph(args);
		const at = (needle: string) => text.indexOf(needle);
		expect(at("composition_base")).toBeLessThan(at("composition_media_overlay_0"));
		expect(at("overlay=126")).toBeLessThan(at("ass='/tmp/text.ass'"));
		expect(at("ass='/tmp/text.ass'")).toBeLessThan(at("composition_logo_"));
		// Document order: the still's slices, then the video's.
		expect([0, 1, 2, 3].map((index) => at(`composition_media_overlay_${index}]`))).toEqual([0, 1, 2, 3].map((index) => at(`composition_media_overlay_${index}]`)).sort((a, b) => a - b));
	});
});

describe("input numbering with every other input present", () => {
	const music = { music: { blocks: [{ id: "bed", url: "https://example.com/music.wav", startSec: 0, volume: 20 }], ducking: true } };
	const sfxSchedule = (plan: ClipCompositionPlan) => ({
		...compileCompositionPlanAudioSchedule(plan),
		soundEffects: [{ id: "sting", sourceRef: "sfx:sting", activeRange: { startSec: 0, endSec: 1 }, gain: 1 }],
	});
	const vfr: WorkerMediaInspection = { ...videoSource, videoClock: { baseRate: { numerator: 30, denominator: 1 }, averageRate: { numerator: 15, denominator: 1 }, variable: true, packetsSampled: 100, constantRate: { numerator: 15, denominator: 1 }, reason: "variable-timestamps" } };
	const logo = { filePath: "/tmp/logo.png", ref: "logo:brand", position: "top-right" as const, opacity: 80, scalePct: 12 };
	const logoAsset = { logo: { state: "available", ref: "logo:brand", settings: { enabled: true, position: "top-right", opacity: 80, scalePct: 12, center: null } } };

	for (const builder of ["single", "broll"] as const) {
		test(`the ${builder} builder: source, logo, overlays, music, SFX, dub, then the frame-grid input`, () => {
			const plan = planFor("vertical", { extra: music, assets: { ...logoAsset, music: { bed: { state: "available", ref: "music:bed", durationSec: 30 } }, ...(builder === "broll" ? { broll: { state: "available", placements: [{ id: "cutaway", ref: "broll:clip", startSec: 0.5, endSec: 1.5 }] } } : {}) } });
			const audio = bindCompositionPlanAudioInputs(sfxSchedule(plan), { music: [{ id: "bed", sourceRef: "music:bed", path: "/tmp/music.wav" }], soundEffects: [{ id: "sting", sourceRef: "sfx:sting", path: "/tmp/sfx.wav" }], dub: { path: "/tmp/dub.mp3" } });
			const args = compile(plan, "vertical", { source: vfr, gridSeekSec: 3.5, audio, assets: { subtitlePath: null, mediaOverlays: files, logo, ...(builder === "broll" ? { broll: { "broll:clip": "/tmp/broll.mp4" } } : {}) } });
			const list = inputs(args);
			const overlays = ["/tmp/overlay.png", "/tmp/overlay.png", "/tmp/overlay.mp4", "/tmp/overlay.mp4"];
			const lead = builder === "broll" ? ["/tmp/source.mp4", "/tmp/broll.mp4"] : ["/tmp/source.mp4"];
			expect(list).toEqual([...lead, "/tmp/logo.png", ...overlays, "/tmp/music.wav", "/tmp/sfx.wav", "/tmp/dub.mp3", "/tmp/source.mp4"]);
			const text = graph(args);
			const first = lead.length;
			// The logo comes first as before; the four overlay inputs follow it, then music, SFX, dub and the grid.
			expect(text).toContain(`[${first}:v]scale=`);
			for (const [index] of overlays.entries()) expect(text).toContain(`[${first + 1 + index}:v]`);
			expect(text).toContain(`[${first + 5}:a]`);
			expect(text).toContain(`[${first + 6}:a]`);
			expect(text).toContain(`[${first + 7}:a]${MIXED_AUDIO_FILTER},apad`);
			expect(text).toContain(`[${first + 8}:v]`);
		});
	}

	test("a cut clip keeps the overlay indexes and their timing on the edited clock", () => {
		const plan = planFor("vertical");
		const args = compile(plan, "vertical", { cutPlan: buildClipCutPlan([{ startSec: 8, endSec: 9 }], { startSec: 0, endSec: 10 }) });
		expect(inputs(args).slice(0, 3)).toEqual(["/tmp/source.mp4", "/tmp/overlay.png", "/tmp/overlay.png"]);
	});

	test("the audiogram builder numbers them after its scene inputs and the logo, before the audio", () => {
		const plan = planFor("vertical", { source: "audio", extra: music, assets: { ...logoAsset, music: { bed: { state: "available", ref: "music:bed", durationSec: 30 } } } });
		const audio = bindCompositionPlanAudioInputs(sfxSchedule(plan), { music: [{ id: "bed", sourceRef: "music:bed", path: "/tmp/music.wav" }], soundEffects: [{ id: "sting", sourceRef: "sfx:sting", path: "/tmp/sfx.wav" }] });
		const args = compile(plan, "vertical", { source: { hasVideo: false, hasAudio: true, hasVisualStream: false, width: 0, height: 0, durationSec: 30, fps: 30 }, audio, assets: { subtitlePath: null, mediaOverlays: files, logo } });
		expect(inputs(args)).toEqual(["/tmp/source.mp4", "/tmp/logo.png", "/tmp/overlay.png", "/tmp/overlay.png", "/tmp/overlay.mp4", "/tmp/overlay.mp4", "/tmp/music.wav", "/tmp/sfx.wav"]);
		const text = graph(args);
		expect(text).toContain("[1:v]scale=");
		expect(text).toContain("[2:v]transpose=clock");
		expect(text).toContain("[6:a]");
		expect(text).toContain("[7:a]");
	});
});

describe("HDR overlay video", () => {
	const hdr: HdrColor = { transfer: "smpte2084", primaries: "bt2020", matrix: "2020_ncl", range: "limited", peak: 1000 } as HdrColor;
	const audioOnly: WorkerMediaInspection = { hasVideo: false, hasAudio: true, hasVisualStream: false, width: 0, height: 0, durationSec: 30, fps: 30 };
	const builders = [
		{ name: "single", source: videoSource, plan: () => planFor("vertical"), assets: {} },
		{ name: "b-roll", source: videoSource, plan: () => planFor("vertical", { assets: { broll: { state: "available", placements: [{ id: "cutaway", ref: "broll:clip", startSec: 0.5, endSec: 1.5 }] } } }), assets: { broll: { "broll:clip": "/tmp/broll.mp4" } } },
		{ name: "audiogram", source: audioOnly, plan: () => planFor("vertical", { source: "audio" }), assets: {} },
	] as const;

	for (const builder of builders) {
		test(`the ${builder.name} builder tone-maps it to SDR before it is scaled, and declares its SDR output`, () => {
			const plan = builder.plan();
			const build = (hdrAssets?: Record<string, HdrColor>) => compile(plan, "vertical", { source: builder.source, assets: { subtitlePath: null, mediaOverlays: files, ...builder.assets, ...(hdrAssets ? { hdr: hdrAssets } : {}) } });
			const args = build({ [VIDEO]: hdr });
			const text = graph(args);
			const video = inputs(args).indexOf("/tmp/overlay.mp4");
			expect(text).toContain(`[${video}:v]zscale=tin=smpte2084`);
			expect(text).toMatch(new RegExp(`\\[${video}:v\\]zscale=[^;]*format=yuv420p,sidedata=mode=delete,scale=1280:720:flags=lanczos,setsar=1,format=rgba`));
			expect(text).toMatch(/\[[^\];]+\]setparams=[^;]*\[composition_sdr_out\]/);
			expect(args[args.indexOf("-map") + 1]).toBe("[composition_sdr_out]");
			// A still has no HDR step.
			expect(text).toContain(`[${inputs(args).indexOf("/tmp/overlay.png")}:v]transpose=clock,format=rgba`);
			// The same overlays without an HDR video add neither the tone map nor the tag.
			const sdr = graph(build());
			expect(sdr).not.toContain("zscale");
			expect(sdr).not.toContain("composition_sdr_out");
		});
	}
});

describe("refusals and degradation", () => {
	const plan = planFor("vertical");

	test("a planned layer with no bound file is refused", () => {
		expect(() => compile(plan, "vertical", { assets: { subtitlePath: null, mediaOverlays: { [IMAGE]: files[IMAGE] } } })).toThrow("clip_composition_media_overlay_input_missing");
		expect(() => compile(plan, "vertical", { assets: { subtitlePath: null } })).toThrow("clip_composition_media_overlay_input_missing");
	});

	test("a file that no planned layer reads is refused", () => {
		expect(() => compile(plan, "vertical", { assets: { subtitlePath: null, mediaOverlays: { ...files, "visual_asset:stray": { path: "/tmp/stray.png" } } } })).toThrow("clip_composition_media_overlay_asset_mismatch");
		expect(() => compile(planFor("vertical", { mediaOverlays: [] }), "vertical", { assets: { subtitlePath: null, mediaOverlays: files } })).toThrow("clip_composition_media_overlay_asset_mismatch");
	});

	test("an animated slice with no frame sequence is refused: FFmpeg never reads the GIF itself", () => {
		const withGif = planFor("vertical", { withoutGif: false });
		expect(() => compile(withGif, "vertical", { assets: { subtitlePath: null, mediaOverlays: { ...files, "visual_asset:parity-gif": { path: "/tmp/overlay.gif" } } } })).toThrow("clip_composition_media_overlay_input_missing");
	});

	test("an overlay whose asset is missing makes no input and no stage, and the plan says so", () => {
		const missing = planFor("vertical", {
			assets: { mediaOverlays: Object.fromEntries(Object.keys(fixture.assets.mediaOverlays).map((key) => [key, { state: "missing" }])) },
		});
		expect(missing.notices.filter((notice) => notice.code === "media_overlay_unavailable")).toHaveLength(2);
		const args = compile(missing, "vertical", { assets: { subtitlePath: null } });
		expect(inputs(args)).toEqual(["/tmp/source.mp4"]);
		expect(graph(args)).not.toContain("media_overlay");
	});

	test("a box partly or wholly off the frame, and a rotated box larger than the frame, compile", () => {
		const overlay = (extra: Record<string, unknown>) => ({ id: "c0000000-0000-4000-8000-0000000000ff", asset: { kind: "visual_asset", id: "a0000000-0000-4000-8000-000000000001", fingerprint: "1".repeat(64) }, startSec: 1, endSec: 3, ...extra });
		for (const extra of [{ centerXPct: 0, centerYPct: 0 }, { centerXPct: 100, centerYPct: 100, scale: 2 }, { rotationDeg: 90, scale: 2 }, { rotationDeg: 45, scale: 2, centerXPct: -0 }]) {
			const turned = planFor("vertical", { mediaOverlays: [studioEditsSchema.parse({ mediaOverlays: [overlay(extra)] }).mediaOverlays[0]!] });
			const [layer] = overlayLayers(turned, "vertical");
			const args = compile(turned, "vertical", { assets: { subtitlePath: null, mediaOverlays: { [IMAGE]: files[IMAGE] } } });
			expect(graph(args)).toContain(`overlay=${layer!.geometry.box.x}:${layer!.geometry.box.y}:`);
		}
		const hung = overlayLayers(planFor("vertical", { mediaOverlays: [studioEditsSchema.parse({ mediaOverlays: [overlay({ centerXPct: 0, centerYPct: 0 })] }).mediaOverlays[0]!] }), "vertical")[0]!;
		expect(hung.geometry.box.x).toBeLessThan(0);
		expect(hung.geometry.box.y).toBeLessThan(0);
	});
});
