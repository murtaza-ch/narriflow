import type { AnimatedFrameSequence } from "./animated-image-frames";
import type { RenderBrandFonts } from "./brand-font-resolution";
import { CAPTION_FONTS_DIRECTORY } from "@narriflow/caption-fonts";
import { WorkflowFailure } from "@narriflow/services/workflow-attempt-contract";
import {
	clipAspectRatioOptions,
	standardFrameRate,
	type ClipAspectRatio,
	type ClipExportResolution,
	type BrandTemplateSnapshot,
	type FrameRate,
	type MediaFacts,
} from "@narriflow/validators";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import {
	HTTP_SOURCE_RW_TIMEOUT_US,
	resolveDisplayGeometry,
	type WorkerMediaInspection,
} from "./worker-process";
import { sourceFrameGridFilter, sourceFrameGridInputArgs } from "./source-frame-grid";
import { buildDuckingVolumeExpression } from "./tasks/ducking";
import { type CaptionTrack, renderCaptionTrack } from "./caption-ass";
import type { CaptionEmojiArtMap } from "./caption-emoji-ass";
import type { ClipCutPlan } from "./tasks/cut-plan";
import {
	CLIP_COMPOSITION_PLAN_VERSION,
	COMPOSITION_MOTION_VERSION,
	SCENE_CONTINUITY_EPSILON_SEC,
	assertCompositionSceneTextRender,
	compositionAssetRef,
	captionSceneCutRanges,
	type ClipCompositionPlan,
	type CompositionBrollVideoLayer,
	type CompositionBrollImageLayer,
	type CompositionInsertedSceneLayer,
	type CompositionMotionPlan,
	type CompositionMotionState,
	type CompositionRect,
	type CompositionSourceVideoLayer,
	type CompositionTargetPlan,
	type CompositionVisualLayer,
	NARRIFLOW_WATERMARK_ART,
	compositionOutputSize,
	compositionRenderScale,
} from "@narriflow/composition-plan";
import { drawtextLiteralText, escapeFilterOptionValue } from "./ffmpeg-text";
import { imageOverlayFilters, type MotionGraphicImageOverlay } from "./motion-graphic-images";
import {
	animatedSequenceInputArgs,
	assertMediaOverlayInputsBound,
	bindMediaOverlayInputs,
	mediaOverlayFilterParts,
	type BoundMediaOverlayInput,
	type MediaOverlayFile,
	type ReportedMediaOverlayInput,
} from "./media-overlay-stage";
import { assertPictureEffectLayer, pictureEffectStageParts } from "./picture-effect-stage";
import { verifiedWatermarkArtPath } from "./watermark-art";

export function compileOptionalMediaValidationCommand(
	filePath: string,
	kind: "video" | "audio" | "image",
): string[] {
	return [
		"-v",
		"error",
		"-i",
		filePath,
		"-map",
		kind === "audio" ? "0:a:0" : "0:v:0",
		"-f",
		"null",
		"-",
	];
}

export function compileCompositionPlanAudiogram(
	plan: ClipCompositionPlan,
	targetId: string,
) {
	if (plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
		throw new Error("unsupported_clip_composition_plan_version");
	}
	const target = plan.targets.find((candidate) => candidate.id === targetId);
	if (!target) throw new Error("clip_composition_target_missing");
	if (target.kind !== "audiogram" || target.scenes.length === 0) {
		throw new Error("clip_composition_audiogram_missing");
	}
	const scene = target.scenes.find((candidate) =>
		candidate.layers.some((layer) => layer.kind === "audiogram"),
	);
	if (!scene) throw new Error("clip_composition_audiogram_missing");
	const layer = scene.layers.find(
		(candidate) => candidate.kind === "audiogram",
	);
	if (
		!layer ||
		layer.sourceRef !== plan.source.ref ||
		layer.destination.x !== 0 ||
		layer.destination.y !== 0 ||
		layer.destination.width !== target.canvas.width ||
		layer.destination.height !== target.canvas.height ||
		layer.waveformHeightRatio <= 0 ||
		layer.waveformHeightRatio > 1
	) {
		throw new Error("invalid_clip_composition_audiogram");
	}
	return {
		sourceRef: layer.sourceRef,
		canvas: target.canvas,
		backgroundColor: layer.backgroundColor,
		waveformColor: layer.waveformColor,
		waveformHeight: Math.round(
			target.canvas.height * layer.waveformHeightRatio,
		),
	};
}


/** Plan ranges are derived arithmetic (start + fade, start + length - fade);
 * edges that are equal on paper can differ by an ulp, which must not fail a
 * render. */
const MUSIC_SCHEDULE_TOLERANCE_SEC = 1e-6;

export function compileCompositionPlanAudioSchedule(plan: ClipCompositionPlan) {
	if (plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
		throw new Error("unsupported_clip_composition_plan_version");
	}
	const schedule = plan.audioSchedule;
	const validRange = (range: { startSec: number; endSec: number }) =>
		Number.isFinite(range.startSec) &&
		Number.isFinite(range.endSec) &&
		range.startSec >= 0 &&
		range.endSec > range.startSec &&
		range.endSec <= plan.editedDurationSec;
	const validFadeRange = (range: { startSec: number; endSec: number }) =>
		Number.isFinite(range.startSec) &&
		Number.isFinite(range.endSec) &&
		range.startSec >= 0 &&
		range.endSec >= range.startSec &&
		range.endSec <= plan.editedDurationSec;
	if (
		!validFadeRange(schedule.outputFades.fadeIn) ||
		!validFadeRange(schedule.outputFades.fadeOut) ||
		!validRange(schedule.source.activeRange) ||
		!Number.isFinite(schedule.source.gain) ||
		schedule.source.gain < 0 ||
		schedule.source.gain > 1
	) {
		throw new Error("invalid_clip_composition_audio_schedule");
	}
	// Music Blocks: one entry each, in timeline order, never overlapping, with
	// fades inside the block's own range.
	const music = schedule.music;
	if (
		music.some((block, index) => {
			const previous = music[index - 1];
			return (
				!validRange(block.activeRange) ||
				(previous !== undefined &&
					previous.activeRange.endSec >
						block.activeRange.startSec + MUSIC_SCHEDULE_TOLERANCE_SEC) ||
				!validFadeRange(block.fades.fadeIn) ||
				!validFadeRange(block.fades.fadeOut) ||
				block.fades.fadeIn.startSec <
					block.activeRange.startSec - MUSIC_SCHEDULE_TOLERANCE_SEC ||
				block.fades.fadeOut.endSec >
					block.activeRange.endSec + MUSIC_SCHEDULE_TOLERANCE_SEC ||
				block.fades.fadeIn.endSec >
					block.fades.fadeOut.startSec + MUSIC_SCHEDULE_TOLERANCE_SEC ||
				!Number.isFinite(block.gain) ||
				block.gain < 0 ||
				block.gain > 1 ||
				!Number.isFinite(block.sourceStartSec) ||
				block.sourceStartSec < 0 ||
				block.ducking.windows.some((window) => !validRange(window))
			);
		}) ||
		new Set(music.map((block) => block.id)).size !== music.length
	) {
		throw new Error("invalid_clip_composition_audio_schedule");
	}
	if (
		schedule.soundEffects.some(
			(effect) =>
				!validRange(effect.activeRange) ||
				!Number.isFinite(effect.gain) ||
				effect.gain < 0 ||
				effect.gain > 1,
		)
	) {
		throw new Error("invalid_clip_composition_audio_schedule");
	}
	if (
		schedule.censors.some((censor, index) => {
			if (!validRange(censor)) return true;
			const previous = schedule.censors[index - 1];
			if (previous && previous.endSec > censor.startSec) return true;
			if (censor.treatment === "mute") return false;
			const durationSec = censor.endSec - censor.startSec;
			return (
				!Number.isFinite(censor.frequencyHz) ||
				censor.frequencyHz < 200 ||
				censor.frequencyHz > 2_000 ||
				!Number.isFinite(censor.gain) ||
				censor.gain < 0 ||
				censor.gain > 0.95 ||
				!Number.isFinite(censor.fadeInSec) ||
				!Number.isFinite(censor.fadeOutSec) ||
				censor.fadeInSec < 0 ||
				censor.fadeOutSec < 0 ||
				censor.fadeInSec + censor.fadeOutSec > durationSec
			);
		})
	) {
		throw new Error("invalid_clip_composition_audio_schedule");
	}
	return {
		scheduleFingerprint: schedule.fingerprint,
		outputFades: schedule.outputFades,
		source: {
			activeRange: schedule.source.activeRange,
			available: schedule.source.available,
			gain: schedule.source.gain,
			muted: schedule.source.muted,
		},
		music: music.map((block) => ({
			id: block.id,
			sourceRef: block.sourceRef,
			activeRange: block.activeRange,
			gain: block.gain,
			sourceStartSec: block.sourceStartSec,
			sourceDurationSec: block.sourceDurationSec,
			loop: block.loop,
			fades: block.fades,
			ducking: block.ducking,
		})),
		soundEffects: schedule.soundEffects.map((effect) => ({
			id: effect.id,
			sourceRef: effect.sourceRef,
			activeRange: effect.activeRange,
			gain: effect.gain,
		})),
		censors: schedule.censors.map((censor) => ({ ...censor })),
	};
}

export type CompositionAudioRenderRequest = ReturnType<
	typeof compileCompositionPlanAudioSchedule
>;

export function bindCompositionPlanAudioInputs(
	request: CompositionAudioRenderRequest,
	resolved: {
		music?: readonly { id: string; sourceRef: string; path: string }[];
		soundEffects?: readonly {
			id: string;
			sourceRef: string;
			path: string;
		}[];
		/** A dub's narration (edited timeline, before inserted scenes). It
		 *  replaces the source's dialogue wherever one is rendered. */
		dub?: { path: string } | null;
	},
) {
	const music = request.music.map((planned) => {
		const input = resolved.music?.find(
			(candidate) =>
				candidate.id === planned.id &&
				candidate.sourceRef === planned.sourceRef,
		);
		if (!input) throw new Error("clip_composition_music_input_missing");
		return { ...planned, path: input.path };
	});
	const soundEffects = request.soundEffects.map((planned) => {
		const input = resolved.soundEffects?.find(
			(candidate) =>
				candidate.id === planned.id &&
				candidate.sourceRef === planned.sourceRef,
		);
		if (!input) throw new Error("clip_composition_sound_effect_input_missing");
		return { ...planned, path: input.path };
	});
	const bound: Omit<typeof request, "music" | "soundEffects"> & {
		music: typeof music;
		soundEffects: typeof soundEffects;
		dub?: { path: string };
	} = { ...request, music, soundEffects };
	// A dub is always available dialogue, even over a source without audio.
	// Without one the request is exactly as before.
	if (resolved.dub) {
		bound.source = { ...request.source, available: true };
		bound.dub = { path: resolved.dub.path };
	}
	return bound;
}

export type BoundCompositionAudioRenderRequest = ReturnType<
	typeof bindCompositionPlanAudioInputs
>;

export function compileCompositionPlanSceneAudio(input: {
	plan: ClipCompositionPlan;
	targetId: string;
	sourceAudioLabel: string | null;
	sceneInputs: ReadonlyArray<{
		sourceRef: string;
		inputIndex: number;
		hasAudio: boolean;
	}>;
	/** The dialogue is a dub: the source's gain and mute do not apply to it. */
	unityGain?: boolean;
}) {
	const target = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	if (
		!target.scenes.some((scene) =>
			scene.layers.some((layer) => layer.kind === "inserted-scene"),
		)
	) {
		return { filterParts: [] as string[], outputLabel: input.sourceAudioLabel };
	}
	const sourceScenes = target.scenes.filter((scene) => scene.sourceRange);
	const sourceLabels = sourceScenes.map(
		(_, index) => `[composition_source_audio_${index}]`,
	);
	const parts: string[] = [];
	if (input.sourceAudioLabel && sourceLabels.length > 1) {
		parts.push(
			`${input.sourceAudioLabel}asplit=${sourceLabels.length}${sourceLabels.join("")}`,
		);
	}
	let sourceIndex = 0;
	const outputs: string[] = [];
	// Source controls belong to the source scenes. Inserted videos carry their
	// own gain/mute settings and must not inherit the source track's controls.
	const sourceGain = input.unityGain
		? null
		: buildSourceGainFilter({
				source: input.plan.audioSchedule.source,
				censors: [],
			});
	target.scenes.forEach((scene, index) => {
		const duration = scene.endSec - scene.startSec;
		const output = `[composition_scene_audio_${index}]`;
		outputs.push(output);
		const inserted = scene.layers.find(
			(layer): layer is CompositionInsertedSceneLayer =>
				layer.kind === "inserted-scene",
		);
		if (!inserted) {
			if (!input.sourceAudioLabel) {
				parts.push(
					`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${duration.toFixed(3)}${output}`,
				);
				return;
			}
			const source =
				sourceLabels.length === 1
					? input.sourceAudioLabel
					: sourceLabels[sourceIndex]!;
			sourceIndex += 1;
			parts.push(
				`${source}atrim=start=${scene.sourceRange!.startSec.toFixed(3)}:end=${scene.sourceRange!.endSec.toFixed(3)},asetpts=PTS-STARTPTS${sourceGain ? `,${sourceGain}` : ""},apad,atrim=duration=${duration.toFixed(3)}${output}`,
			);
			return;
		}
		if (inserted.content.kind === "video" && !inserted.content.muted) {
			const asset = input.sceneInputs.find(
				(candidate) => candidate.sourceRef === inserted.sourceRef,
			);
			if (asset?.hasAudio) {
				parts.push(
					`[${asset.inputIndex}:a]atrim=start=${inserted.content.sourceStartSec.toFixed(3)}:end=${inserted.content.sourceEndSec.toFixed(3)},asetpts=PTS-STARTPTS,volume=${(inserted.content.volume / 100).toFixed(3)},apad,atrim=duration=${duration.toFixed(3)}${output}`,
				);
				return;
			}
		}
		parts.push(
			`anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${duration.toFixed(3)}${output}`,
		);
	});
	parts.push(
		`${outputs.join("")}concat=n=${outputs.length}:v=0:a=1[composition_scene_audio]`,
	);
	return { filterParts: parts, outputLabel: "[composition_scene_audio]" };
}

function assertCompositionMotion(
	motion: CompositionMotionPlan,
	canvas: { width: number; height: number },
): void {
	if (motion.version !== COMPOSITION_MOTION_VERSION) {
		throw new Error("unsupported_composition_motion_version");
	}
	const validRange = (range: { startSec: number; endSec: number }) =>
		Number.isFinite(range.startSec) &&
		Number.isFinite(range.endSec) &&
		range.startSec >= motion.activeRange.startSec &&
		range.endSec <= motion.activeRange.endSec &&
		range.endSec > range.startSec;
	const validRect = (
		rect: CompositionMotionState["crop"],
		allowEmpty: boolean,
	) =>
		[rect.x, rect.y, rect.width, rect.height].every(
			(value) => Number.isFinite(value) && Number.isInteger(value),
		) &&
		rect.x >= 0 &&
		rect.y >= 0 &&
		rect.width >= (allowEmpty ? 0 : 2) &&
		rect.height >= (allowEmpty ? 0 : 2) &&
		rect.x + rect.width <= canvas.width &&
		rect.y + rect.height <= canvas.height;
	const validState = (state: CompositionMotionState) =>
		Number.isFinite(state.opacity) &&
		state.opacity >= 0 &&
		state.opacity <= 1 &&
		Number.isFinite(state.transform.translateX) &&
		Number.isFinite(state.transform.translateY) &&
		Number.isFinite(state.transform.scale) &&
		state.transform.scale > 0 &&
		validRect(state.crop, false) &&
		validRect(state.clip, true);
	const windows = [motion.entrance, motion.exit].filter(
		(window): window is NonNullable<typeof window> => window !== null,
	);
	if (
		motion.activeRange.startSec < 0 ||
		motion.activeRange.endSec <= motion.activeRange.startSec ||
		!validState(motion.restingState) ||
		windows.some(
			(window) =>
				!validRange(window.range) ||
				!validState(window.from) ||
				!validState(window.to),
		) ||
		(motion.entrance &&
			motion.exit &&
			motion.entrance.range.endSec > motion.exit.range.startSec)
	) {
		throw new Error("invalid_composition_motion_plan");
	}
}

function motionValueExpression(input: {
	motion: CompositionMotionPlan;
	timeOffsetSec: number;
	resting: number;
	read: (state: CompositionMotionState) => number;
}): string {
	const interpolate = (
		from: number,
		to: number,
		startSec: number,
		endSec: number,
	) => {
		const start = startSec - input.timeOffsetSec;
		const end = endSec - input.timeOffsetSec;
		const duration = Math.max(0.001, end - start);
		return `${from.toFixed(6)}+${(to - from).toFixed(6)}*clip((t-${start.toFixed(6)})/${duration.toFixed(6)},0,1)`;
	};
	let expression = input.resting.toFixed(6);
	if (input.motion.entrance) {
		const window = input.motion.entrance;
		expression = `if(lt(t,${(window.range.endSec - input.timeOffsetSec).toFixed(6)}),${interpolate(input.read(window.from), input.read(window.to), window.range.startSec, window.range.endSec)},${expression})`;
	}
	if (input.motion.exit) {
		const window = input.motion.exit;
		expression = `if(gte(t,${(window.range.startSec - input.timeOffsetSec).toFixed(6)}),${interpolate(input.read(window.from), input.read(window.to), window.range.startSec, window.range.endSec)},${expression})`;
	}
	return expression;
}

export function compositionMotionFilters(input: {
	motion: CompositionMotionPlan | null;
	width: number;
	height: number;
	backgroundColor: string;
	timeOffsetSec?: number;
}) {
	if (!input.motion) return "";
	assertCompositionMotion(input.motion, {
		width: input.width,
		height: input.height,
	});
	const offset = input.timeOffsetSec ?? 0;
	const states = [
		input.motion.restingState,
		input.motion.entrance?.from,
		input.motion.entrance?.to,
		input.motion.exit?.from,
		input.motion.exit?.to,
	].filter((state): state is CompositionMotionState => state !== undefined);
	const expr = (
		resting: number,
		read: (state: CompositionMotionState) => number,
	) =>
		motionValueExpression({
			motion: input.motion!,
			timeOffsetSec: offset,
			resting,
			read,
		});
	const filters: string[] = [];
	const backgroundColor = input.backgroundColor.startsWith("#")
		? `0x${input.backgroundColor.slice(1)}`
		: input.backgroundColor;
	for (const window of [input.motion.entrance, input.motion.exit]) {
		if (!window || window.from.opacity === window.to.opacity) continue;
		const type = window.from.opacity < window.to.opacity ? "in" : "out";
		filters.push(
			`fade=t=${type}:st=${(window.range.startSec - offset).toFixed(3)}:d=${(window.range.endSec - window.range.startSec).toFixed(3)}`,
		);
	}
	const cropChanged = states.some(
		(state) =>
			JSON.stringify(state.crop) !==
			JSON.stringify(input.motion!.restingState.crop),
	);
	if (cropChanged) {
		const crop = input.motion.restingState.crop;
		const cropWidth = expr(crop.width, (state) => state.crop.width);
		const cropHeight = expr(crop.height, (state) => state.crop.height);
		const cropX = expr(crop.x, (state) => state.crop.x);
		const cropY = expr(crop.y, (state) => state.crop.y);
		filters.push(
			`scale=w='max(2,round(iw*${input.width}/(${cropWidth})/2)*2)':h='max(2,round(ih*${input.height}/(${cropHeight})/2)*2)':eval=frame`,
			`crop=${input.width}:${input.height}:x='max(0,(${cropX})*${input.width}/(${cropWidth}))':y='max(0,(${cropY})*${input.height}/(${cropHeight}))'`,
		);
	}
	const transformChanged = states.some(
		(state) =>
			JSON.stringify(state.transform) !==
			JSON.stringify(input.motion!.restingState.transform),
	);
	if (transformChanged) {
		const transform = input.motion.restingState.transform;
		const scale = expr(transform.scale, (state) => state.transform.scale);
		const x = expr(transform.translateX, (state) => state.transform.translateX);
		const y = expr(transform.translateY, (state) => state.transform.translateY);
		// `crop` and `pad` fix their input size when the graph is configured, and `scale eval=frame` changes it
		// every frame, so a crop that reads `iw` or a pad that centres on `iw` is wrong from the second frame on.
		// Every size here is spelled out: the picture is first padded (shrinking scales only) to the size that
		// holds the smallest scale, scaled by the frame's scale, and a canvas-sized window is cropped from the middle.
		const smallest = Math.min(1, ...states.map((state) => state.transform.scale));
		const padWidth = Math.max(input.width, Math.ceil(input.width / smallest / 2) * 2);
		const padHeight = Math.max(input.height, Math.ceil(input.height / smallest / 2) * 2);
		const scaledWidth = `max(2,round(${padWidth}*(${scale})/2)*2)`;
		const scaledHeight = `max(2,round(${padHeight}*(${scale})/2)*2)`;
		if (padWidth > input.width || padHeight > input.height) {
			filters.push(
				`pad=${padWidth}:${padHeight}:${(padWidth - input.width) / 2}:${(padHeight - input.height) / 2}:color=${backgroundColor}`,
			);
		}
		filters.push(
			`scale=w='${scaledWidth}':h='${scaledHeight}':eval=frame`,
			`crop=${input.width}:${input.height}:x='(${scaledWidth}-${input.width})/2-(${x})':y='(${scaledHeight}-${input.height})/2-(${y})'`,
		);
	}
	const clipChanged = states.some(
		(state) =>
			JSON.stringify(state.clip) !==
			JSON.stringify(input.motion!.restingState.clip),
	);
	if (clipChanged) {
		const clip = input.motion.restingState.clip;
		const clipX = expr(clip.x, (state) => state.clip.x);
		const clipY = expr(clip.y, (state) => state.clip.y);
		const clipWidth = expr(clip.width, (state) => state.clip.width);
		const clipHeight = expr(clip.height, (state) => state.clip.height);
		const color = backgroundColor;
		filters.push(
			`drawbox=x=0:y=0:w='max(0,${clipX})':h=${input.height}:color=${color}:t=fill`,
			`drawbox=x='min(${input.width},(${clipX})+(${clipWidth}))':y=0:w='max(0,${input.width}-((${clipX})+(${clipWidth})))':h=${input.height}:color=${color}:t=fill`,
			`drawbox=x=0:y=0:w=${input.width}:h='max(0,${clipY})':color=${color}:t=fill`,
			`drawbox=x=0:y='min(${input.height},(${clipY})+(${clipHeight}))':w=${input.width}:h='max(0,${input.height}-((${clipY})+(${clipHeight})))':color=${color}:t=fill`,
		);
	}
	return filters.length ? `,${filters.join(",")},setsar=1` : "";
}

function escapeSubtitlePath(filePath: string): string {
	return filePath.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
}

/** A planned free `center` wins: the logo's centre lands at that percent of
 *  the frame. Otherwise the grid cell, inset by the plan's margin. */
function logoOverlayPosition(
	position: string,
	center: { xPct: number; yPct: number } | null,
	margin: { xPx: number; yPx: number },
) {
	if (center) {
		// A plain decimal fraction of the frame (never exponent notation).
		const fraction = (pct: number) => String(Number((pct / 100).toFixed(6)));
		return {
			x: `W*${fraction(center.xPct)}-w/2`,
			y: `H*${fraction(center.yPct)}-h/2`,
		};
	}
	const [vertical, horizontal] = position.split("-");
	const x =
		horizontal === "left"
			? `${margin.xPx}`
			: horizontal === "right"
				? `W-w-${margin.xPx}`
				: "(W-w)/2";
	const y =
		vertical === "top"
			? `${margin.yPx}`
			: vertical === "bot"
				? `H-h-${margin.yPx}`
				: "(H-h)/2";
	return { x, y };
}

/** An enabled watermark draws only the known badge, inside the frame the
 *  output scale produces. Anything else fails closed. */
function assertWatermarkPlacement(
	watermark: Extract<
		Extract<CompositionVisualLayer, { kind: "output-treatment" }>["watermark"],
		{ enabled: true }
	>,
	canvas: { width: number; height: number },
	resolution: ClipExportResolution,
): void {
	if (watermark.art !== NARRIFLOW_WATERMARK_ART.id) {
		throw new Error("invalid_clip_composition_watermark_art");
	}
	const frame = compositionOutputSize(canvas, resolution);
	const { outputPx, rectPx } = watermark;
	if (outputPx.width !== frame.width || outputPx.height !== frame.height) {
		throw new Error("invalid_clip_composition_watermark_frame");
	}
	if (
		![rectPx.x, rectPx.y, rectPx.width, rectPx.height].every(Number.isInteger) ||
		rectPx.x < 0 ||
		rectPx.y < 0 ||
		rectPx.width <= 0 ||
		rectPx.height <= 0 ||
		rectPx.x + rectPx.width > outputPx.width ||
		rectPx.y + rectPx.height > outputPx.height
	) {
		throw new Error("invalid_clip_composition_watermark_rect");
	}
}

/**
 * The Motion Graphic stage as written for a render: each run's script (a file) and, after it, the image
 * overlays of the graphic that closed the run, each with the local file of its upload.
 */
export interface MotionGraphicStage {
	readonly runs: readonly {
		readonly assPath: string;
		readonly images: readonly { readonly overlay: MotionGraphicImageOverlay; readonly imagePath: string; readonly orientation?: number }[];
	}[];
}

/**
 * `:original_size=WxH` on a doubled 4K target, nothing on any other. libass scales a script's text, borders and drawings
 * to the frame but blurs `\blur` by the frame's own pixels unless it knows the size the script was written for.
 */
function assOriginalSize(target: CompositionTargetPlan): string {
	return target.planCanvas ? `:original_size=${target.planCanvas.width}x${target.planCanvas.height}` : "";
}

/** The filter parts that burn `stage` over `source` into `output`, in paint order; `prefix` names the intermediate labels and `originalSize` is `assOriginalSize` of the target. */
export function motionGraphicStageFilters(stage: MotionGraphicStage, source: string, output: string, prefix: string, originalSize = ""): string[] {
	const steps = stage.runs.flatMap((run) => [{ ass: run.assPath } as const, ...run.images.map((image) => ({ image }) as const)]);
	const parts: string[] = [];
	let from = source;
	steps.forEach((step, index) => {
		const to = index === steps.length - 1 ? output : `[${prefix}_${index}]`;
		if ("ass" in step) parts.push(`${from}ass='${escapeSubtitlePath(step.ass)}':fontsdir='${escapeSubtitlePath(CAPTION_FONTS_DIRECTORY)}'${originalSize}${to}`);
		else parts.push(...imageOverlayFilters(step.image.overlay, step.image.imagePath, from, to, `[${prefix}_${index}_image]`, step.image.orientation));
		from = to;
	});
	return parts;
}

/** Translates the target's already-ordered visual schedule into FFmpeg syntax.
 * It does not inspect the editor document or select timing, precedence,
 * entitlement, geometry, or optional-media fallbacks. */
export function compileCompositionPlanVisualLayers(input: {
	plan: ClipCompositionPlan;
	targetId: string;
	inputLabel: string;
	outputLabel: string;
 captionFontsDirectory?: string;
	subtitlePath?: string | null;
	/** The target's Text Layer script (`compileCompositionPlanTextLayers`). */
	textAssPath?: string | null;
	/** Fonts the text script draws with; the vendored caption faces by default. */
	textFontsDirectory?: string;
	/** The target's Motion Graphic stage (`compileCompositionPlanMotionGraphics`, scripts written to files); it draws the vendored faces. */
	motionStage?: MotionGraphicStage | null;
	logoInputIndex?: number | null;
	/** One bound input per Media Overlay layer slice, in layer order (`bindMediaOverlayInputs`). */
	mediaOverlayInputs?: readonly BoundMediaOverlayInput[];
	/** HDR optional video by asset ref; an HDR overlay video is tone-mapped first. */
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	/** The render's output frame rate, the rate the final `-r` uses. The picture-effects stage runs on it (D10);
	 * required only when the target has a picture layer. */
	fps?: FrameRate;
	/** Tests only: another copy of the badge to verify and draw. */
	watermarkArtPath?: string;
}): {
	filterParts: string[];
	logoInput: { sourceRef: string; inputIndex: number } | null;
	mediaOverlayInputs: ReportedMediaOverlayInput[];
} {
	if (input.plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
		throw new Error("unsupported_clip_composition_plan_version");
	}
	const target = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	// A 4K target that was not doubled would render a 1080p file.
	if (compositionRenderScale(target) !== 1 && !target.planCanvas) throw new Error("clip_composition_target_not_scaled");
	const originalSize = assOriginalSize(target);

	let previousZIndex = -Infinity;
	for (const layer of target.visualLayers) {
		assertRect(
			layer.destination,
			target.canvas,
			"invalid_clip_composition_visual_destination",
		);
		if (
			layer.zIndex < previousZIndex ||
			layer.activeRange.startSec < 0 ||
			layer.activeRange.endSec <= layer.activeRange.startSec ||
			layer.activeRange.endSec >
				input.plan.editedDurationSec + SCENE_CONTINUITY_EPSILON_SEC
		) {
			throw new Error("invalid_clip_composition_visual_layers");
		}
		previousZIndex = layer.zIndex;
		if (layer.kind === "picture_effects" || layer.kind === "picture_covers") {
			assertPictureEffectLayer(layer, target.canvas);
		}
	}

	type Stage = (
		source: string,
		output: string,
		stageIndex: number,
	) => {
		parts: string[];
		logoInput?: { sourceRef: string; inputIndex: number };
		mediaOverlayInput?: ReportedMediaOverlayInput;
	};
	const stages: Stage[] = [];
	let captionsAdded = false;
	let textAdded = false;
	let motionAdded = false;
	// `fps=F` opens the first picture stage; the frame clock survives every stage after it.
	let pictureClockSet = false;
	for (const layer of target.visualLayers) {
		if (layer.kind === "picture_effects" || layer.kind === "picture_covers") {
			// Above the composed picture and below Media Overlays, text, graphics, captions and logo (effects, z 26);
			// above all of them and below the watermark (covers, z 60). D4.
			const fps = input.fps;
			if (!fps) throw new Error("clip_composition_picture_effects_fps_missing");
			const stageClock = !pictureClockSet;
			pictureClockSet = true;
			stages.push((source, output, stageIndex) => ({
				parts: pictureEffectStageParts({
					layer,
					canvas: target.canvas,
					fps,
					clipEndSec: input.plan.editedDurationSec,
					source,
					output,
					prefix: `composition_picture_${stageIndex}`,
					stageClock,
				}),
			}));
		} else if (layer.kind === "text" && !textAdded) {
			// Every Text Layer of the target is in one script, burned at the first one's place (under the captions).
			textAdded = true;
			stages.push((source, output) => {
				if (!input.textAssPath) {
					throw new Error("clip_composition_text_asset_missing");
				}
				return {
					parts: [`${source}ass='${escapeSubtitlePath(input.textAssPath)}':fontsdir='${escapeSubtitlePath(input.textFontsDirectory ?? CAPTION_FONTS_DIRECTORY)}'${originalSize}${output}`],
				};
			});
		} else if (layer.kind === "motion_graphic" && !motionAdded) {
			// Every graphic of the target is in one script, burned at the first one's place (over the text, under the captions).
			motionAdded = true;
			stages.push((source, output, stageIndex) => {
				if (!input.motionStage || input.motionStage.runs.length === 0) {
					throw new Error("clip_composition_motion_graphic_asset_missing");
				}
				return { parts: motionGraphicStageFilters(input.motionStage, source, output, `composition_mg_${stageIndex}`, originalSize) };
			});
		} else if (layer.kind === "caption" && !captionsAdded) {
			captionsAdded = true;
			stages.push((source, output) => {
				if (!input.subtitlePath) {
					throw new Error("clip_composition_caption_asset_missing");
				}
				const filter = input.subtitlePath.endsWith(".ass")
					? `ass='${escapeSubtitlePath(input.subtitlePath)}':fontsdir='${escapeSubtitlePath(input.captionFontsDirectory ?? CAPTION_FONTS_DIRECTORY)}'`
					: `subtitles='${escapeSubtitlePath(input.subtitlePath)}'`;
				return { parts: [`${source}${filter}${originalSize}${output}`] };
			});
		} else if (layer.kind === "media-overlay") {
			// An animated slice with no frame in its range was left out when the inputs were bound: no input, no stage.
			if (layer.mediaKind === "animated-image" && !input.mediaOverlayInputs?.some((candidate) => candidate.layer.id === layer.id)) continue;
			// Over the picture, B-roll and inserted scenes; under the text, graphics, captions and logo.
			stages.push((source, output, stageIndex) => {
				const bound = input.mediaOverlayInputs?.find((candidate) => candidate.layer.id === layer.id);
				if (!bound) throw new Error("clip_composition_media_overlay_input_missing");
				const hdr = input.hdrAssets?.[layer.sourceRef];
				return {
					parts: mediaOverlayFilterParts({
						layer,
						inputIndex: bound.inputIndex,
						orientation: bound.file.orientation,
						hdrChain: layer.mediaKind === "video" && hdr ? hdrToSdrChain(hdr) : null,
						sequence: bound.sequence,
						source,
						output,
						label: `[composition_media_overlay_${stageIndex}]`,
					}),
					mediaOverlayInput: { layerId: layer.id, sourceRef: layer.sourceRef, inputIndex: bound.inputIndex },
				};
			});
		} else if (layer.kind === "logo") {
			stages.push((source, output, stageIndex) => {
				if (input.logoInputIndex == null) {
					throw new Error("clip_composition_logo_input_missing");
				}
				const logoLabel = `[composition_logo_${stageIndex}]`;
				const position = logoOverlayPosition(
					layer.position,
					layer.center,
					layer.margin,
				);
				return {
					parts: [
						`[${input.logoInputIndex}:v]scale=${layer.widthPx}:-1,format=rgba,colorchannelmixer=aa=${layer.opacity.toFixed(3)}${logoLabel}`,
						`${source}${logoLabel}overlay=${position.x}:${position.y}${output}`,
					],
					logoInput: {
						sourceRef: layer.sourceRef,
						inputIndex: input.logoInputIndex,
					},
				};
			});
		} else if (layer.kind === "output-treatment") {
			const downscale =
				layer.resolution === "720p"
					? "scale=trunc(iw*2/3/2)*2:trunc(ih*2/3/2)*2"
					: null;
			const watermark = layer.watermark;
			if (!watermark.enabled) {
				if (downscale) {
					stages.push((source, output) => ({
						parts: [`${source}${downscale}${output}`],
					}));
				}
				continue;
			}
			assertWatermarkPlacement(watermark, target.planCanvas ?? target.canvas, layer.resolution);
			const artPath = verifiedWatermarkArtPath(input.watermarkArtPath);
			stages.push((source, output, stageIndex) => {
				const badgeLabel = `[composition_watermark_${stageIndex}]`;
				const frameLabel = downscale
					? `[composition_output_${stageIndex}]`
					: source;
				const { x, y, width, height } = watermark.rectPx;
				return {
					parts: [
						`movie=filename=${escapeFilterOptionValue(artPath)},scale=${width}:${height}:flags=lanczos,format=rgba${badgeLabel}`,
						...(downscale ? [`${source}${downscale}${frameLabel}`] : []),
						`${frameLabel}${badgeLabel}overlay=x=${x}:y=${y}:eof_action=repeat${output}`,
					],
				};
			});
		}
	}

	if (stages.length === 0) {
		return {
			filterParts:
				input.inputLabel === input.outputLabel
					? []
					: [`${input.inputLabel}null${input.outputLabel}`],
			logoInput: null,
			mediaOverlayInputs: [],
		};
	}
	const filterParts: string[] = [];
	let source = input.inputLabel;
	let logoInput: { sourceRef: string; inputIndex: number } | null = null;
	const mediaOverlayInputs: ReportedMediaOverlayInput[] = [];
	stages.forEach((stage, index) => {
		const output =
			index === stages.length - 1
				? input.outputLabel
				: `[composition_visual_${index}]`;
		const compiled = stage(source, output, index);
		filterParts.push(...compiled.parts);
		if (compiled.logoInput) logoInput = compiled.logoInput;
		if (compiled.mediaOverlayInput) mediaOverlayInputs.push(compiled.mediaOverlayInput);
		source = output;
	});
	return { filterParts, logoInput, mediaOverlayInputs };
}

function baseOnlyTarget(target: CompositionTargetPlan): CompositionTargetPlan {
	const hasInsertions = target.scenes.some((scene) =>
		scene.layers.some((layer) => layer.kind === "inserted-scene"),
	);
	const scenes = target.scenes
		.filter(
			(scene) => !scene.layers.some((layer) => layer.kind === "inserted-scene"),
		)
		.map((scene) => ({
			...scene,
			layers: scene.layers.filter(
				(layer) => layer.kind === "source-video" || layer.kind === "background",
			),
		}));
	// Final-time source fragments retain their own geometry and sourceRange.
	// Coalescing across an insertion would consume different source frames.
	if (hasInsertions) return { ...target, scenes };
	const coalesced = scenes.reduce<typeof scenes>((result, scene) => {
		const previous = result[result.length - 1];
		if (
			previous &&
			Math.abs(previous.endSec - scene.startSec) <=
				SCENE_CONTINUITY_EPSILON_SEC &&
			JSON.stringify(previous.layers) === JSON.stringify(scene.layers)
		) {
			result[result.length - 1] = { ...previous, endSec: scene.endSec };
		} else {
			result.push(scene);
		}
		return result;
	}, []);
	return { ...target, scenes: coalesced };
}

function plannedCompositionBrollPlacements(
	plan: ClipCompositionPlan,
	targetId: string,
): Array<{
	id: string;
	sourceRef: string;
	startSec: number;
	endSec: number;
	audio: "source";
	kind: "image" | "video";
	visibleRanges: Array<{ startSec: number; endSec: number }>;
}> {
	if (plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
		throw new Error("unsupported_clip_composition_plan_version");
	}
	const target = plan.targets.find((candidate) => candidate.id === targetId);
	if (!target) throw new Error("clip_composition_target_missing");

	const fragments = new Map<
		string,
		{
			layer: CompositionBrollVideoLayer | CompositionBrollImageLayer;
			ranges: Array<[number, number]>;
		}
	>();
	for (const scene of target.scenes) {
		const active = scene.layers.filter(
			(
				layer,
			): layer is CompositionBrollVideoLayer | CompositionBrollImageLayer =>
				layer.kind === "broll-video" || layer.kind === "broll-image",
		);
		if (active.length > 1) {
			throw new Error("invalid_clip_composition_broll_overlap");
		}
		for (const layer of active) {
			assertRect(
				layer.destination,
				target.canvas,
				"invalid_clip_composition_destination",
			);
			if (
				layer.sourceRef.length === 0 ||
				layer.fit !== "cover" ||
				(layer.kind === "broll-video" && layer.audio !== "source") ||
				layer.destination.x !== 0 ||
				layer.destination.y !== 0 ||
				layer.destination.width !== target.canvas.width ||
				layer.destination.height !== target.canvas.height ||
				layer.activeRange.startSec < 0 ||
				layer.activeRange.endSec <= layer.activeRange.startSec ||
				scene.startSec < layer.activeRange.startSec ||
				scene.endSec > layer.activeRange.endSec
			) {
				throw new Error("invalid_clip_composition_broll_layer");
			}
			const existing = fragments.get(layer.id);
			if (existing) {
				if (
					existing.layer.sourceRef !== layer.sourceRef ||
					existing.layer.kind !== layer.kind ||
					existing.layer.activeRange.startSec !== layer.activeRange.startSec ||
					existing.layer.activeRange.endSec !== layer.activeRange.endSec
				) {
					throw new Error("invalid_clip_composition_broll_layer");
				}
				existing.ranges.push([scene.startSec, scene.endSec]);
			} else {
				fragments.set(layer.id, {
					layer,
					ranges: [[scene.startSec, scene.endSec]],
				});
			}
		}
	}

	return [...fragments.values()]
		.map(({ layer, ranges }) => {
			const ordered = ranges.sort((left, right) => left[0] - right[0]);
			let cursor = layer.activeRange.startSec;
			const visibleRanges: Array<{ startSec: number; endSec: number }> = [];
			for (const [startSec, endSec] of ordered) {
				if (startSec < cursor - SCENE_CONTINUITY_EPSILON_SEC) {
					throw new Error("invalid_clip_composition_broll_layer");
				}
				if (startSec > cursor + SCENE_CONTINUITY_EPSILON_SEC) {
					// B-roll may be hidden by inserted Scenes. Any other missing
					// fragment contradicts the plan's advertised active range.
					for (const scene of target.scenes) {
						if (scene.endSec <= cursor || scene.startSec >= startSec) continue;
						if (
							Math.abs(scene.startSec - cursor) >
								SCENE_CONTINUITY_EPSILON_SEC ||
							!scene.layers.some(
								(candidate) => candidate.kind === "inserted-scene",
							)
						) {
							throw new Error("invalid_clip_composition_broll_layer");
						}
						cursor = scene.endSec;
					}
					if (Math.abs(startSec - cursor) > SCENE_CONTINUITY_EPSILON_SEC)
						throw new Error("invalid_clip_composition_broll_layer");
				}
				const previous = visibleRanges.at(-1);
				if (
					previous &&
					Math.abs(previous.endSec - startSec) <= SCENE_CONTINUITY_EPSILON_SEC
				)
					previous.endSec = endSec;
				else visibleRanges.push({ startSec, endSec });
				cursor = endSec;
			}
			if (
				Math.abs(cursor - layer.activeRange.endSec) >
				SCENE_CONTINUITY_EPSILON_SEC
			) {
				throw new Error("invalid_clip_composition_broll_layer");
			}
			return {
				id: layer.id,
				sourceRef: layer.sourceRef,
				startSec: layer.activeRange.startSec,
				endSec: layer.activeRange.endSec,
				audio: "source" as const,
				kind:
					layer.kind === "broll-image"
						? ("image" as const)
						: ("video" as const),
				visibleRanges,
			};
		})
		.sort((left, right) => left.startSec - right.startSec);
}

function assertRect(
	rect: CompositionRect,
	bounds: { width: number; height: number } | null,
	code: string,
): void {
	if (
		![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
		![rect.x, rect.y, rect.width, rect.height].every(Number.isInteger) ||
		rect.x < 0 ||
		rect.y < 0 ||
		rect.width <= 0 ||
		rect.height <= 0 ||
		(bounds !== null &&
			(rect.x + rect.width > bounds.width ||
				rect.y + rect.height > bounds.height))
	) {
		throw new Error(code);
	}
}

function cropCoordinateExpression(
	crop: { x: number; y: number },
	track: readonly { timeSec: number; x: number; y: number }[] | undefined,
	sceneStartSec: number,
	axis: "x" | "y",
): string {
	if (!track?.length) return String(Math.round(crop[axis]));
	const points = track.map((keyframe) => ({
		timeSec: keyframe.timeSec - sceneStartSec,
		value: Math.round(keyframe[axis]),
	}));
	let expression = String(points[points.length - 1]!.value);
	for (let index = points.length - 2; index >= 0; index -= 1) {
		const left = points[index]!;
		const right = points[index + 1]!;
		const linear = `${left.value}+(${right.value}-${left.value})*(t-${left.timeSec.toFixed(3)})/${Math.max(0.001, right.timeSec - left.timeSec).toFixed(3)}`;
		// Between keys the position is floored to the even grid, as `interpolateCompositionCropTrack` does for the preview.
		expression = `if(lt(t,${right.timeSec.toFixed(3)}),2*floor((${linear})/2),${expression})`;
	}
	return expression;
}

function cropFilter(
	crop: { x: number; y: number; width: number; height: number },
	track: readonly { timeSec: number; x: number; y: number }[] | undefined,
	sceneStartSec: number,
): string {
	if (!track?.length) {
		return `crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`;
	}
	return `crop=${crop.width}:${crop.height}:x='${cropCoordinateExpression(crop, track, sceneStartSec, "x")}':y='${cropCoordinateExpression(crop, track, sceneStartSec, "y")}'`;
}

/**
 * The source's picture at its size on the canvas. Lanczos keeps more detail than the default bicubic: 0.4 to 1.3 VMAF
 * higher on eight real 1080p clips cropped to vertical, for up to 3 % more bytes, with no visible halos (2026-12-22).
 */
const footageScale = (size: { readonly width: number; readonly height: number }) => `scale=${size.width}:${size.height}:flags=lanczos`;

/**
 * The parts that round a scaled layer's corners: `source` with the mask as its alpha, into `output`. The mask is one
 * frame, drawn once and held for the layer's run: an expression run on every frame would cost more than the encode.
 */
function roundedCornerParts(
	layer: CompositionSourceVideoLayer,
	source: string,
	maskLabel: string,
	output: string,
): string[] {
	const { width, height } = layer.destination;
	const radius = layer.mask!.radiusPx;
	if (
		!Number.isFinite(radius) ||
		radius <= 0 ||
		radius > Math.min(width, height) / 2
	) {
		throw new Error("invalid_clip_composition_source_mask");
	}
	const formattedRadius = radius.toFixed(3);
	const alpha =
		`if(lte(hypot(max(abs(X-W/2)-(W/2-${formattedRadius}),0),` +
		`max(abs(Y-H/2)-(H/2-${formattedRadius}),0)),${formattedRadius}),255,0)`;
	return [
		`color=c=black:s=${width}x${height}:r=1:d=1,format=gray,geq=lum='${alpha}'${maskLabel}`,
		`${source}${maskLabel}alphamerge${output}`,
	];
}

export function compileCompositionPlanInsertedSceneSequence(input: {
	plan: ClipCompositionPlan;
	targetId: string;
	baseVideoLabel: string;
	outputLabel: string;
	trailingChain?: string;
	fps?: GeneratedFrameRate;
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedSceneAssets?: Readonly<
		Record<string, { path: string; kind: "image" | "video" }>
	>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
	sceneInputStartIndex?: number;
}) {
	const target = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	const sourceFragments = target.scenes.filter((scene) => scene.sourceRange);
	const sourceLabels = sourceFragments.map(
		(_, index) => `[composition_source_fragment_${index}]`,
	);
	const filterParts: string[] = [];
	if (sourceLabels.length > 1)
		filterParts.push(
			`${input.baseVideoLabel}split=${sourceLabels.length}${sourceLabels.join("")}`,
		);
	const compiledSourceScenes = new Map<string, string>();
	sourceFragments.forEach((scene, index) => {
		const source =
			sourceLabels.length === 1 ? input.baseVideoLabel : sourceLabels[index]!;
		const output = `[composition_audiogram_fragment_${index}]`;
		filterParts.push(
			`${source}trim=start=${scene.sourceRange!.startSec.toFixed(3)}:end=${scene.sourceRange!.endSec.toFixed(3)},setpts=PTS-STARTPTS,setsar=1${output}`,
		);
		compiledSourceScenes.set(scene.id, output);
	});
	const sequence = compileInsertedSceneSequence({
		...input,
		compiledSourceScenes,
	});
	return {
		...sequence,
		filterParts: [...filterParts, ...sequence.filterParts],
	};
}

function compileInsertedSceneSequence(input: {
	plan: ClipCompositionPlan;
	targetId: string;
	compiledSourceScenes: ReadonlyMap<string, string>;
	outputLabel: string;
	trailingChain?: string;
	fps?: GeneratedFrameRate;
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedSceneAssets?: Readonly<
		Record<string, { path: string; kind: "image" | "video" }>
	>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
	sceneInputStartIndex?: number;
	/** Source scenes keep their frames' time from their own start (`layScenesOnEditedClock`). */
	videoClockIsEdited?: boolean;
}) {
	const target = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	const insertedLayers = target.scenes.flatMap((scene) =>
		scene.layers.filter(
			(layer): layer is CompositionInsertedSceneLayer =>
				layer.kind === "inserted-scene",
		),
	);
	if (insertedLayers.length === 0) {
		throw new Error("clip_composition_inserted_scenes_missing");
	}
	const uniqueLayers = [
		...new Map(
			insertedLayers
				.filter((layer) => layer.sourceRef !== null)
				.map((layer) => [layer.sourceRef!, layer]),
		).values(),
	];
	if (uniqueLayers.length > 0 && input.sceneInputStartIndex == null) {
		throw new Error("clip_composition_scene_input_index_missing");
	}
	const sceneInputs = uniqueLayers.map((layer, index) => {
		const asset = input.resolvedSceneAssets?.[layer.sourceRef!];
		if (!asset || asset.kind !== layer.content.kind) {
			throw new Error("clip_composition_scene_input_missing");
		}
		return {
			...asset,
			sourceRef: layer.sourceRef!,
			inputIndex: input.sceneInputStartIndex! + index,
		};
	});
	let cursor = 0;
	for (const scene of target.scenes) {
		if (
			Math.abs(scene.startSec - cursor) > SCENE_CONTINUITY_EPSILON_SEC ||
			scene.endSec <= scene.startSec
		) {
			throw new Error("invalid_clip_composition_scenes");
		}
		cursor = scene.endSec;
	}
	if (
		Math.abs(cursor - input.plan.editedDurationSec) >
		SCENE_CONTINUITY_EPSILON_SEC
	) {
		throw new Error("invalid_clip_composition_scenes");
	}

	if (input.compiledSourceScenes.size === 0)
		throw new Error("invalid_clip_composition_source_scenes");
	const parts: string[] = [];
	const outputs: string[] = [];
	const fps = generatedFrameRate(input.fps);
	target.scenes.forEach((scene, sceneIndex) => {
		const output = `[composition_insert_sequence_${sceneIndex}]`;
		outputs.push(output);
		const duration = scene.endSec - scene.startSec;
		const inserted = scene.layers.find(
			(layer): layer is CompositionInsertedSceneLayer =>
				layer.kind === "inserted-scene",
		);
		if (!inserted) {
			const source = input.compiledSourceScenes.get(scene.id);
			if (!source) throw new Error("invalid_clip_composition_source_scenes");
			parts.push(`${source}null${output}`);
			return;
		}
		const color =
			inserted.content.kind === "color"
				? inserted.content.color
				: inserted.content.backgroundColor;
		const motionFilters = compositionMotionFilters({
			motion: inserted.motion,
			width: target.canvas.width,
			height: target.canvas.height,
			backgroundColor: color,
			timeOffsetSec: scene.startSec,
		});
		if (inserted.content.kind === "color") {
			if (inserted.textRender !== null) {
				throw new Error("invalid_clip_composition_scene_text");
			}
			parts.push(
				`color=c=0x${color.slice(1)}:s=${target.canvas.width}x${target.canvas.height}:r=${fps}:d=${duration.toFixed(3)},format=yuv420p${motionFilters}${output}`,
			);
			return;
		}
		if (inserted.content.kind === "text") {
			assertCompositionSceneTextRender(inserted.textRender, target.canvas);
			const textContent = inserted.content;
			const textRender = inserted.textRender;
			const fontSelector = textContent.fontAsset
				? (() => {
						const fontPath =
							input.resolvedSceneFonts?.[
								compositionAssetRef(
									"brand_font",
									`${textContent.fontAsset.id}:${textContent.fontAsset.fingerprint}`,
								)
							];
						if (!fontPath)
							throw new Error("clip_composition_scene_font_missing");
						return `fontfile=${escapeFilterOptionValue(fontPath)}`;
					})()
				: `font=${escapeFilterOptionValue(textContent.fontFamily)}`;
			const textBlockHeightPx =
				textRender.lines.length * textRender.lineHeightPx;
			const drawTextFilters = textRender.lines
				.map(
					(line, index) =>
						`drawtext=${fontSelector}:${drawtextLiteralText(line)}` +
						`:fontcolor=0x${textContent.color.slice(1)}` +
						`:fontsize=${textRender.fontSizePx}` +
						":x=(w-text_w)/2" +
						`:y=(h-${textBlockHeightPx})/2+${index * textRender.lineHeightPx}` +
						`+(${textRender.lineHeightPx}-text_h)/2`,
				)
				.join(",");
			parts.push(
				`color=c=0x${color.slice(1)}:s=${target.canvas.width}x${target.canvas.height}:r=${fps}:d=${duration.toFixed(3)},` +
					`${drawTextFilters},format=yuv420p${motionFilters}${output}`,
			);
			return;
		}
		if (inserted.textRender !== null) {
			throw new Error("invalid_clip_composition_scene_text");
		}
		const asset = sceneInputs.find(
			(candidate) => candidate.sourceRef === inserted.sourceRef,
		);
		if (!asset) throw new Error("clip_composition_scene_input_missing");
		const fit =
			inserted.content.fit === "cover"
				? `scale=${target.canvas.width}:${target.canvas.height}:force_original_aspect_ratio=increase,crop=${target.canvas.width}:${target.canvas.height}`
				: `scale=${target.canvas.width}:${target.canvas.height}:force_original_aspect_ratio=decrease,pad=${target.canvas.width}:${target.canvas.height}:(ow-iw)/2:(oh-ih)/2:color=0x${inserted.content.backgroundColor.slice(1)}`;
		const trim =
			inserted.content.kind === "video"
				? `trim=start=${inserted.content.sourceStartSec.toFixed(3)}:end=${inserted.content.sourceEndSec.toFixed(3)},setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${duration.toFixed(3)},trim=duration=${duration.toFixed(3)}`
				: `trim=duration=${duration.toFixed(3)},setpts=PTS-STARTPTS`;
		const hdr = inserted.sourceRef ? input.hdrAssets?.[inserted.sourceRef] : undefined;
		parts.push(
			`[${asset.inputIndex}:v]${trim},${hdr ? `${hdrToSdrChain(hdr)},` : ""}${fit},setsar=1,format=yuv420p${motionFilters}${output}`,
		);
	});
	const trailingSuffix = input.trailingChain ? `,${input.trailingChain}` : "";
	const output = `format=yuv420p${trailingSuffix}${input.outputLabel}`;
	parts.push(
		...(input.videoClockIsEdited
			? layScenesOnEditedClock({
					scenes: target.scenes,
					labels: outputs,
					durationSec: input.plan.editedDurationSec,
					output,
				})
			: [`${outputs.join("")}concat=n=${outputs.length}:v=1:a=0,${output}`]),
	);
	return { filterParts: parts, sceneInputs };
}

/** The rate generated scenes and backgrounds run at: a plain number, or the
 *  exact rational text of a normalized variable-rate source. */
export type GeneratedFrameRate = number | string;

/** An inserted scene's downloaded file. An animated image carries the frame sequence FFmpeg reads in place of the GIF. */
export interface ResolvedSceneAsset {
	path: string;
	kind: "image" | "video";
	hasAudio: boolean;
	sequence?: AnimatedFrameSequence;
}

/** The scene input's options and file: a looped still, a looped video, or an animated image's sequence at the output rate. */
function sceneInputArgs(asset: ResolvedSceneAsset): string[] {
	if (asset.sequence) return animatedSequenceInputArgs(asset.sequence);
	return [...(asset.kind === "image" ? ["-loop", "1"] : ["-stream_loop", "-1"]), "-i", asset.path];
}

function generatedFrameRate(fps: GeneratedFrameRate | undefined): GeneratedFrameRate {
	if (typeof fps === "string") return fps;
	return fps && fps > 0 ? fps : 30;
}

function rationalText(rate: { numerator: number; denominator: number }): string {
	return rate.denominator === 1 ? `${rate.numerator}` : `${rate.numerator}/${rate.denominator}`;
}

/** Ordinary sources keep the raw rate; a variable-rate source uses the exact
 *  rational it was normalized to. */
function generatedFrameRateOf(probe: WorkerMediaInspection): GeneratedFrameRate {
	const constant = probe.videoClock?.constantRate;
	return constant ? rationalText(constant) : probe.fps;
}

/** The audiogram's frame rate: its `color` background (lavfi's default rate) and `showwaves` run at it. */
export const AUDIOGRAM_FPS = 25;

/**
 * The rate of the frames a target's `ass` stages see: the delivered rate for video, the audiogram's for an
 * audio-only source. Text Layer events are timed on these frames, and animated-image sequences are scheduled
 * and read at it: a rounded rate (29970/1000 for 30000/1001) drifts across a GIF frame boundary.
 */
export function compositionFrameRate(probe: WorkerMediaInspection): FrameRate {
	return probe.hasVideo ? renderOutputFrameRate(probe) : { numerator: AUDIOGRAM_FPS, denominator: 1 };
}

/** The rate a video render is delivered at: the source's own clock, or the
 *  constant rate a variable-rate source was normalized to. The encoder is told
 *  this rate and the output validator expects it, so they cannot drift apart. */
export function renderOutputFrameRate(probe: WorkerMediaInspection): FrameRate {
	return (
		probe.videoClock?.constantRate ??
		probe.facts?.videos[0]?.rFrameRate ??
		standardFrameRate(probe.fps) ?? { numerator: 30, denominator: 1 }
	);
}

/**
 * Places a cut render's composed picture on the output frame grid once,
 * anchored at edited time 0. A cut keeps each frame's true time, which sits a
 * fraction of a frame off the grid; the encoder's `-r` only corrects drift over
 * 1.1 frames, so it would leave the picture up to that far from the sound.
 * Here each frame takes the slot nearest its edited time, an empty slot repeats
 * the previous frame, the later of two frames in one slot is kept, and the
 * picture has `round(durationSec × rate)` slots: at most half a frame off the
 * sound in every kept segment. The one cloned frame keeps fps's end-of-stream
 * rounding from dropping the final slot; the trim removes it when it is spare.
 */
export function cutFrameGridChain(rate: FrameRate, durationSec: number): string {
	const slots = Math.max(1, Math.round((durationSec * rate.numerator) / rate.denominator));
	return (
		`fps=${rate.numerator}/${rate.denominator}:start_time=0:round=near,` +
		`tpad=stop_mode=clone:stop=1,trim=end_frame=${slots}`
	);
}

type MediaVideoFacts = MediaFacts["videos"][number];

/** How one HDR video is read: the zscale names of its signal and the peak the
 *  tone map is scaled to. */
export interface HdrColor {
	transfer: "smpte2084" | "arib-std-b67";
	primaries: "2020" | "709" | "smpte432" | "smpte431";
	matrix: "2020_ncl" | "2020_cl" | "709" | "170m" | "470bg";
	range: "limited" | "full";
	/** Signal peak in units of 100 cd/m2, the linear scale the tone map runs at. */
	peak: number;
}

/** Peak assumed for PQ without usable mastering or content-light metadata, and
 *  the nominal peak of HLG (1000 cd/m2, 10 on the 100-nit linear scale). */
const HDR_DEFAULT_PEAK = 10;
const HDR_PRIMARIES: Readonly<Record<string, HdrColor["primaries"]>> = {
	bt2020: "2020",
	bt709: "709",
	smpte432: "smpte432",
	smpte431: "smpte431",
};
const HDR_MATRICES: Readonly<Record<string, HdrColor["matrix"]>> = {
	bt2020nc: "2020_ncl",
	bt2020c: "2020_cl",
	bt709: "709",
	smpte170m: "170m",
	bt470bg: "470bg",
};

function usableNits(nits: number | null | undefined): number | null {
	return typeof nits === "number" && Number.isFinite(nits) && nits >= 100 && nits <= 10_000
		? nits
		: null;
}

/** Dolby Vision streams decode through their base layer. Profile 5 and any
 *  stream without a signal-compatible base layer cannot be converted correctly
 *  with FFmpeg's CPU filters, so they fail instead of being relabeled. */
function assertDolbyVisionBaseLayer(video: MediaVideoFacts): void {
	const dolby = video.dolbyVision;
	if (!dolby) return;
	if (!dolby.baseLayerPresent || dolby.profile === 5 || dolby.baseLayerSignalCompatibilityId === 0) {
		throw new CompositionCommandFailure(
			"hdr_dolby_vision_unsupported",
			`Dolby Vision profile ${dolby.profile ?? "unknown"} has no HDR10, HLG or SDR compatible base layer to convert`,
			"permanent",
		);
	}
}

/** The HDR reading of a source video, or null when it is SDR (and so keeps its
 *  existing filter path). A PQ or HLG transfer decides it; any missing or odd
 *  companion fact takes a documented assumption so the video is still converted
 *  correctly instead of failing: BT.2020 primaries and matrix, limited range,
 *  and the default peak. PQ scales to MaxCLL, else the mastering display peak,
 *  when either is a plausible 100..10000 cd/m2. */
export function hdrColorOf(probe: WorkerMediaInspection): HdrColor | null {
	const video = probe.hasVideo ? probe.facts?.videos[0] : undefined;
	if (!video) return null;
	const transfer = video.colorTransfer;
	if (transfer !== "smpte2084" && transfer !== "arib-std-b67") return null;
	assertDolbyVisionBaseLayer(video);
	const primaries = HDR_PRIMARIES[video.colorPrimaries ?? ""] ?? "2020";
	const peak =
		transfer === "arib-std-b67"
			? HDR_DEFAULT_PEAK
			: (usableNits(video.contentLight?.maxContent) ??
					usableNits(video.masteringDisplay?.maxLuminance) ??
					HDR_DEFAULT_PEAK * 100) / 100;
	return {
		transfer,
		primaries,
		matrix: HDR_MATRICES[video.colorSpace ?? ""] ?? (primaries === "709" ? "709" : "2020_ncl"),
		range: video.colorRange === "pc" ? "full" : "limited",
		peak: Math.round(peak * 1000) / 1000,
	};
}

/** Linearize in the source's own signal, convert primaries in linear light,
 *  tone-map with Hable, and encode limited-range BT.709 yuv420p. Declares the
 *  frames BT.709 SDR, which drops the PQ/HLG tags with them. The first zscale
 *  states the input explicitly so untagged or half-tagged files still convert. */
function hdrToSdrChain(hdr: HdrColor): string {
	return (
		`zscale=tin=${hdr.transfer}:pin=${hdr.primaries}:min=${hdr.matrix}:rin=${hdr.range}:t=linear:npl=100,` +
		"format=gbrpf32le,zscale=p=bt709," +
		`tonemap=tonemap=hable:desat=0:peak=${hdr.peak},` +
		"zscale=t=bt709:m=bt709:p=bt709:r=limited:dither=ordered,format=yuv420p"
	);
}

/** The color tags a converted-SDR render writes on its final frames. The
 *  encoder stage below and the output validator both read this one value. */
export const SDR_OUTPUT_COLOR = {
	colorRange: "tv",
	colorSpace: "bt709",
	colorTransfer: "bt709",
	colorPrimaries: "bt709",
} as const;

/** The delivered pixel format of every composition render. Declared on the
 *  encoder, so a graph that ends in 4:4:4 (an RGB overlay under a transition)
 *  is converted rather than encoded as High 4:4:4 Predictive. */
export const OUTPUT_PIXEL_FORMAT = "yuv420p";

/** x264 settings. `ceiling` bounds the bitrate a constant quality may reach, in bits per second and bits. */
export interface CompositionEncoder {
	readonly preset: string;
	readonly crf: string;
	readonly ceiling?: { readonly maxrate: number; readonly bufsize: number };
}

/** `-r` gives every delivered frame a duration. FFmpeg 7's `setpts` clears them
 *  and the mp4 muxer then writes the last sample with duration 0, which an
 *  edit list hides: the header counts one frame more than any player decodes. */
function x264VideoArgs(encoder: CompositionEncoder, frameRate?: FrameRate): string[] {
	return [
		"-c:v",
		"libx264",
		"-preset",
		encoder.preset,
		"-crf",
		encoder.crf,
		...(encoder.ceiling ? ["-maxrate", String(encoder.ceiling.maxrate), "-bufsize", String(encoder.ceiling.bufsize)] : []),
		"-pix_fmt",
		OUTPUT_PIXEL_FORMAT,
		...(frameRate ? ["-r", rationalText(frameRate)] : []),
	];
}

/** Whether a render converts HDR to SDR, and so asserts {@link SDR_OUTPUT_COLOR}.
 *  Every other render passes its source tags through whatever the filter graph
 *  leaves on the frames, which the validator checks for HDR tags only. */
export function rendersConvertedSdr(
	probe: WorkerMediaInspection,
	hasHdrAssets: boolean,
): boolean {
	return Boolean(hdrColorOf(probe)) || hasHdrAssets;
}

/** A render that converted any HDR video declares its limited-range BT.709
 *  result on the final frames, so a concat or overlay after the conversion
 *  cannot leave the file untagged. SDR renders add nothing. */
function sdrTagStage(
	probe: WorkerMediaInspection,
	hdrAssets: Readonly<Record<string, HdrColor>> | undefined,
	label: string,
): { label: string; filterParts: string[] } {
	if (!rendersConvertedSdr(probe, Object.keys(hdrAssets ?? {}).length > 0)) {
		return { label, filterParts: [] };
	}
	const output = "[composition_sdr_out]";
	const tags = SDR_OUTPUT_COLOR;
	return {
		label: output,
		filterParts: [
			`${label}setparams=color_primaries=${tags.colorPrimaries}:color_trc=${tags.colorTransfer}:colorspace=${tags.colorSpace}:range=${tags.colorRange}${output}`,
		],
	};
}

function hdrSourceStage(
	probe: WorkerMediaInspection,
	label: string,
): { label: string; filterParts: string[] } {
	const hdr = hdrColorOf(probe);
	if (!hdr) return { label, filterParts: [] };
	const output = "[composition_sdr_source]";
	return { label: output, filterParts: [`${label}${hdrToSdrChain(hdr)}${output}`] };
}

/** A variable-rate source becomes constant-rate here, on the one frame grid
 *  anchored at source time 0 (`sourceFrameGridFilter`), before any cut, scene
 *  or layer splits it. The camera detector and the preview proxy run the same
 *  grid, so every consumer sees the same frames at the same source times and a
 *  cut, trim or insertion afterwards behaves as it does on a constant-rate
 *  source. Ordinary sources add nothing. */
function constantRateSourceStage(
	probe: WorkerMediaInspection,
	label: string,
	seekSec: number,
): { label: string; filterParts: string[] } {
	const constant = probe.hasVideo ? probe.videoClock?.constantRate : null;
	if (!constant) return { label, filterParts: [] };
	const output = "[composition_constant_rate_source]";
	return {
		label: output,
		filterParts: [`${label}${sourceFrameGridFilter(constant, seekSec)}${output}`],
	};
}

/** A source on the frame grid reads its video from its own last input, opened
 *  with `-noaccurate_seek` and `-itsoffset` (`sourceFrameGridInputArgs`) so the
 *  frame before a window that opens inside a gap survives the seek and every
 *  frame keeps its true timestamp. Source audio stays on
 *  input 0, which keeps its exact seek, so A/V sync is the one the other
 *  sources have. An ordinary source reads both from input 0. */
function sourceFrameGridInput(
	probe: WorkerMediaInspection,
	index: number,
): { label: string; args: (params: { sourcePath: string; gridSeekSec: number }) => string[] } | null {
	if (!probe.hasVideo || !probe.videoClock?.constantRate) return null;
	return {
		label: `[${index}:v]`,
		args: ({ sourcePath, gridSeekSec }) => [
			...httpSourceInputArgs(sourcePath),
			...sourceFrameGridInputArgs(gridSeekSec),
			"-i",
			sourcePath,
		],
	};
}

/** FFmpeg autorotation has already applied the display matrix when the source
 *  is decoded, so the planner works in display orientation. A non-square pixel
 *  aspect is the one correction left for the graph: scale to the planned square
 *  pixel size and declare SAR 1:1 before any crop. Ordinary sources add
 *  nothing. */
function displaySourceStage(
	probe: WorkerMediaInspection,
	plan: ClipCompositionPlan,
	label: string,
): { label: string; filterParts: string[] } {
	const geometry = displayGeometryStage(probe, plan, label);
	const sdr = hdrSourceStage(probe, geometry.label);
	return {
		label: sdr.label,
		filterParts: [...geometry.filterParts, ...sdr.filterParts],
	};
}

function displayGeometryStage(
	probe: WorkerMediaInspection,
	plan: ClipCompositionPlan,
	label: string,
): { label: string; filterParts: string[] } {
	const unchanged = { label, filterParts: [] };
	if (!probe.hasVideo) return unchanged;
	const geometry = resolveDisplayGeometry(probe);
	if (!geometry.oriented && !geometry.anamorphic) return unchanged;
	if (plan.source.width !== geometry.width || plan.source.height !== geometry.height) {
		throw new CompositionCommandFailure(
			"clip_composition_source_geometry_mismatch",
			`The plan was made for ${plan.source.width}x${plan.source.height} but the displayed source is ${geometry.width}x${geometry.height}`,
			"permanent",
		);
	}
	if (!geometry.anamorphic) return unchanged;
	const output = "[composition_display_source]";
	return {
		label: output,
		filterParts: [`${label}scale=${geometry.width}:${geometry.height},setsar=1${output}`],
	};
}

/**
 * The source clock. Input `-ss` makes every decoded frame's PTS its source time
 * minus the requested window start, with source time measured from the
 * container start, so a video that starts after its audio keeps that gap. The
 * camera detector reads the same clock (`layout-evidence-runtime.ts`), the plan
 * stores boundaries on it, and the Studio preview's `video.currentTime` shares
 * its origin (the container start). No stage here may rebase video to its first
 * decoded frame: that frame sits up to a frame (or a late video start) after
 * the seek, and discarding the offset moves every later camera switch by it.
 * The scene trims and a cut's `select` read this clock directly.
 */
export function compileCompositionPlanVideo(input: {
	plan: ClipCompositionPlan;
	targetId: string;
	videoInputLabel: string;
	/** Cut video already carries the shared edited-time clock. */
	videoClockIsEdited?: boolean;
	outputLabel: string;
	trailingChain?: string;
	backgroundImageInputIndex?: number | null;
	fps?: GeneratedFrameRate;
	/** HDR optional video layers by asset ref; each is tone-mapped to SDR
	 *  before it is fitted or overlaid. Absent for ordinary SDR layers. */
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedBrollAssets?: Readonly<Record<string, string>>;
	brollInputStartIndex?: number;
	resolvedSceneAssets?: Readonly<
		Record<string, { path: string; kind: "image" | "video" }>
	>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
	sceneInputStartIndex?: number;
}): {
	filterParts: string[];
	backgroundImageInputRequired: boolean;
	brollInputs: Array<{
		sourceRef: string;
		path: string;
		inputIndex: number;
		startSec: number;
		endSec: number;
		kind: "image" | "video";
	}>;
	sceneInputs: Array<{
		sourceRef: string;
		path: string;
		kind: "image" | "video";
		inputIndex: number;
	}>;
} {
	if (input.plan.version !== CLIP_COMPOSITION_PLAN_VERSION) {
		throw new Error("unsupported_clip_composition_plan_version");
	}
	const plannedTarget = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!plannedTarget) throw new Error("clip_composition_target_missing");
	const insertedLayers = plannedTarget.scenes.flatMap((scene) =>
		scene.layers.filter(
			(layer): layer is CompositionInsertedSceneLayer =>
				layer.kind === "inserted-scene",
		),
	);
	const uniqueSceneLayers = [
		...new Map(
			insertedLayers
				.filter((layer) => layer.sourceRef !== null)
				.map((layer) => [layer.sourceRef!, layer]),
		).values(),
	];
	if (uniqueSceneLayers.length > 0 && input.sceneInputStartIndex == null) {
		throw new Error("clip_composition_scene_input_index_missing");
	}
	const sceneInputs = uniqueSceneLayers.map((layer, index) => {
		const asset = input.resolvedSceneAssets?.[layer.sourceRef!];
		if (!asset || asset.kind !== layer.content.kind) {
			throw new Error("clip_composition_scene_input_missing");
		}
		return {
			...asset,
			sourceRef: layer.sourceRef!,
			inputIndex: input.sceneInputStartIndex! + index,
		};
	});

	if (insertedLayers.length > 0) {
		let cursor = 0;
		for (const scene of plannedTarget.scenes) {
			if (
				Math.abs(scene.startSec - cursor) > SCENE_CONTINUITY_EPSILON_SEC ||
				scene.endSec <= scene.startSec
			) {
				throw new Error("invalid_clip_composition_scenes");
			}
			cursor = scene.endSec;
		}
		if (
			Math.abs(cursor - input.plan.editedDurationSec) >
			SCENE_CONTINUITY_EPSILON_SEC
		) {
			throw new Error("invalid_clip_composition_scenes");
		}
	}
	const brollPlacements = plannedCompositionBrollPlacements(
		input.plan,
		input.targetId,
	);
	if (brollPlacements.length > 0 && input.brollInputStartIndex == null) {
		throw new Error("clip_composition_broll_input_index_missing");
	}
	const brollInputs = brollPlacements.map((placement, index) => {
		const path = input.resolvedBrollAssets?.[placement.sourceRef];
		if (!path) throw new Error("clip_composition_broll_input_missing");
		return {
			sourceRef: placement.sourceRef,
			path,
			inputIndex: input.brollInputStartIndex! + index,
			startSec: placement.startSec,
			endSec: placement.endSec,
			kind: placement.kind,
		};
	});
	const baseOutputLabel =
		brollInputs.length > 0 ? "[composition_base]" : input.outputLabel;
	const trailingSuffix = input.trailingChain ? `,${input.trailingChain}` : "";
	const baseSuffix = brollInputs.length === 0 ? trailingSuffix : "";
	const finalize = (result: {
		filterParts: string[];
		backgroundImageInputRequired: boolean;
	}) => {
		if (brollInputs.length === 0) {
			return { ...result, brollInputs, sceneInputs };
		}
		let current = baseOutputLabel;
		brollInputs.forEach((asset, index) => {
			const layer = `[composition_broll_${index}]`;
			const next =
				index === brollInputs.length - 1
					? input.outputLabel
					: `[composition_broll_stage_${index}]`;
			const visible = brollPlacements[index]!.visibleRanges.map(
				(range) => `gte(t,${range.startSec})*lt(t,${range.endSec})`,
			).join("+");
			const hdr = input.hdrAssets?.[asset.sourceRef];
			result.filterParts.push(
				`[${asset.inputIndex}:v]${hdr ? `${hdrToSdrChain(hdr)},` : ""}scale=${plannedTarget.canvas.width}:${plannedTarget.canvas.height}:` +
					`force_original_aspect_ratio=increase,crop=${plannedTarget.canvas.width}:` +
					`${plannedTarget.canvas.height},format=rgba` +
					`,setpts=PTS-STARTPTS+${asset.startSec}/TB${layer}`,
				`${current}${layer}overlay=0:0:enable='${visible}'` +
					`${index === brollInputs.length - 1 ? trailingSuffix : ""}${next}`,
			);
			current = next;
		});
		return { ...result, brollInputs, sceneInputs };
	};
	const target = baseOnlyTarget(plannedTarget);
	const hasInsertedScenes = insertedLayers.length > 0;
	// One static full-canvas Fill scene (an unanalysed clip, or Fill with no
	// face to follow) needs no source clock, trim or scene label: crop and
	// scale the input directly.
	const onlyLayer =
		!hasInsertedScenes && target.scenes.length === 1
			? target.scenes[0]!.layers[0]
			: undefined;
	if (
		onlyLayer?.kind === "source-video" &&
		target.scenes[0]!.layers.length === 1 &&
		!onlyLayer.mask &&
		(onlyLayer.sourceCropTrack?.length ?? 0) === 0 &&
		onlyLayer.destination.x === 0 &&
		onlyLayer.destination.y === 0 &&
		onlyLayer.destination.width === target.canvas.width &&
		onlyLayer.destination.height === target.canvas.height
	) {
		if (onlyLayer.sourceRef !== input.plan.source.ref) {
			throw new Error("invalid_clip_composition_source_ref");
		}
		assertRect(
			onlyLayer.sourceCrop,
			input.plan.source,
			"invalid_clip_composition_source_crop",
		);
		const crop = onlyLayer.sourceCrop;
		return finalize({
			filterParts: [
				`${input.videoInputLabel}crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},` +
					`${footageScale(target.canvas)},setsar=1,` +
					`format=yuv420p${baseSuffix}${baseOutputLabel}`,
			],
			backgroundImageInputRequired: false,
		});
	}
	{
		if (target.scenes.length === 0) {
			throw new Error("invalid_clip_composition_scenes");
		}
		const sourceClock = "[composition_source_clock]";
		const parts: string[] = [
			`${input.videoInputLabel}settb=AVTB${sourceClock}`,
		];
		const sceneInputs = target.scenes.map((_, index) =>
			target.scenes.length === 1
				? sourceClock
				: `[composition_scene_${index}_src]`,
		);
		if (target.scenes.length > 1) {
			parts.push(
				`${sourceClock}split=${target.scenes.length}${sceneInputs.join("")}`,
			);
		}
		const imageBackgroundSceneIndexes = target.scenes.flatMap((scene, index) =>
			scene.layers.some(
				(layer) =>
					layer.kind === "background" && layer.fill.kind === "image",
			)
				? [index]
				: [],
		);
		if (
			imageBackgroundSceneIndexes.length > 0 &&
			input.backgroundImageInputIndex == null
		) {
			throw new Error("clip_composition_background_input_missing");
		}
		const imageBackgroundInputs = new Map<number, string>();
		if (imageBackgroundSceneIndexes.length === 1) {
			imageBackgroundInputs.set(
				imageBackgroundSceneIndexes[0]!,
				`[${input.backgroundImageInputIndex}:v]`,
			);
		} else if (imageBackgroundSceneIndexes.length > 1) {
			const labels = imageBackgroundSceneIndexes.map(
				(sceneIndex) => `[composition_scene_${sceneIndex}_background_src]`,
			);
			parts.push(
				`[${input.backgroundImageInputIndex}:v]split=${labels.length}${labels.join("")}`,
			);
			imageBackgroundSceneIndexes.forEach((sceneIndex, index) => {
				imageBackgroundInputs.set(sceneIndex, labels[index]!);
			});
		}
		let cursor = 0;
		let sourceCursor = 0;
		const sceneOutputs: string[] = [];
		target.scenes.forEach((scene, sceneIndex) => {
			if (
				!hasInsertedScenes &&
				(Math.abs(scene.startSec - cursor) > SCENE_CONTINUITY_EPSILON_SEC ||
					scene.endSec <= scene.startSec ||
					(sceneIndex === target.scenes.length - 1 &&
						Math.abs(scene.endSec - input.plan.editedDurationSec) >
							SCENE_CONTINUITY_EPSILON_SEC))
			) {
				throw new Error("invalid_clip_composition_scenes");
			}
			cursor = scene.endSec;
			const sourceRange = hasInsertedScenes ? scene.sourceRange : scene;
			if (
				!sourceRange ||
				!Number.isFinite(sourceRange.startSec) ||
				!Number.isFinite(sourceRange.endSec) ||
				sourceRange.startSec < 0 ||
				sourceRange.endSec <= sourceRange.startSec ||
				(hasInsertedScenes &&
					(Math.abs(sourceRange.startSec - sourceCursor) >
						SCENE_CONTINUITY_EPSILON_SEC ||
						Math.abs(
							sourceRange.endSec -
								sourceRange.startSec -
								(scene.endSec - scene.startSec),
						) > SCENE_CONTINUITY_EPSILON_SEC))
			) {
				throw new Error("invalid_clip_composition_source_scenes");
			}
			sourceCursor = sourceRange.endSec;
			const trimLabel = `[composition_scene_${sceneIndex}_trim]`;
			const sceneOutput = `[composition_scene_${sceneIndex}]`;
			sceneOutputs.push(sceneOutput);
			// On the edited clock a scene keeps each frame's time from its own start
			// (`layScenesOnEditedClock`).
			const sceneClock = input.videoClockIsEdited
				? `PTS-${sourceRange.startSec.toFixed(6)}/TB`
				: "PTS-STARTPTS";
			parts.push(
				`${sceneInputs[sceneIndex]}trim=start=${sourceRange.startSec.toFixed(6)}:` +
					`end=${sourceRange.endSec.toFixed(6)},setpts=${sceneClock}${trimLabel}`,
			);
			const layers = [...scene.layers]
				.filter((layer) => layer.kind === "source-video")
				.sort((left, right) => left.zIndex - right.zIndex);
			const backgroundLayers = scene.layers.filter(
				(layer) => layer.kind === "background",
			);
			if (layers.length === 0 || layers.length > 4) {
				throw new Error("invalid_clip_composition_layers");
			}
			if (backgroundLayers.length > 1) {
				throw new Error("invalid_clip_composition_layers");
			}
			const backgroundLayer = backgroundLayers[0] ?? null;
			if (backgroundLayer) {
				assertRect(
					backgroundLayer.destination,
					target.canvas,
					"invalid_clip_composition_destination",
				);
				if (
					backgroundLayer.destination.x !== 0 ||
					backgroundLayer.destination.y !== 0 ||
					backgroundLayer.destination.width !== target.canvas.width ||
					backgroundLayer.destination.height !== target.canvas.height
				) {
					throw new Error("unsupported_clip_composition_destination");
				}
				if (
					backgroundLayer.fill.kind === "blur" &&
					(!Number.isFinite(backgroundLayer.fill.sigmaPx) ||
						backgroundLayer.fill.sigmaPx < 0 ||
						backgroundLayer.fill.sigmaPx >
							Math.max(target.canvas.width, target.canvas.height))
				) {
					throw new Error("invalid_clip_composition_background_blur");
				}
			}
			for (const layer of layers) {
				if (layer.sourceRef !== input.plan.source.ref) {
					throw new Error("invalid_clip_composition_source_ref");
				}
				assertRect(
					layer.sourceCrop,
					input.plan.source,
					"invalid_clip_composition_source_crop",
				);
				assertRect(
					layer.destination,
					target.canvas,
					"invalid_clip_composition_destination",
				);
				let previousTrackTime = -Infinity;
				if ((layer.sourceCropTrack?.length ?? 0) > 48) {
					throw new Error("invalid_clip_composition_source_crop_track");
				}
				for (const keyframe of layer.sourceCropTrack ?? []) {
					assertRect(keyframe, input.plan.source, "invalid_clip_composition_source_crop_track");
					if (
						!Number.isFinite(keyframe.timeSec) ||
						keyframe.timeSec <= previousTrackTime ||
						keyframe.timeSec < scene.startSec - 0.001 ||
						keyframe.timeSec > scene.endSec + 0.001 ||
						keyframe.width !== layer.sourceCrop.width ||
						keyframe.height !== layer.sourceCrop.height
					) throw new Error("invalid_clip_composition_source_crop_track");
					previousTrackTime = keyframe.timeSec;
				}
			}

			const isFullCanvasSingle =
				backgroundLayer === null &&
				layers.length === 1 &&
				layers[0]!.destination.x === 0 &&
				layers[0]!.destination.y === 0 &&
				layers[0]!.destination.width === target.canvas.width &&
				layers[0]!.destination.height === target.canvas.height &&
				!layers[0]!.mask;
			if (isFullCanvasSingle) {
				const layer = layers[0]!;
				const crop = layer.sourceCrop;
				parts.push(
					`${trimLabel}${cropFilter(crop, layer.sourceCropTrack, scene.startSec)},` +
						`${footageScale(target.canvas)},setsar=1,` +
						`format=yuv420p${sceneOutput}`,
				);
				return;
			}

			const isExactStack =
				backgroundLayer === null &&
				layers.length === 2 &&
				layers.every(
					(layer) =>
						layer.destination.x === 0 &&
						layer.destination.width === target.canvas.width &&
						!layer.mask,
				) &&
				layers[0]!.destination.y === 0 &&
				layers[1]!.destination.y === layers[0]!.destination.height &&
				layers[0]!.destination.height + layers[1]!.destination.height ===
					target.canvas.height;
			if (isExactStack) {
				const sourceLabels = layers.map(
					(_, layerIndex) =>
						`[composition_scene_${sceneIndex}_layer_${layerIndex}_src]`,
				);
				const outputLabels = layers.map(
					(_, layerIndex) =>
						`[composition_scene_${sceneIndex}_layer_${layerIndex}]`,
				);
				parts.push(`${trimLabel}split=2${sourceLabels.join("")}`);
				layers.forEach((layer, layerIndex) => {
					const crop = layer.sourceCrop;
					const isFullSource =
						crop.x === 0 &&
						crop.y === 0 &&
						crop.width === input.plan.source.width &&
						crop.height === input.plan.source.height;
					const cropPrefix = isFullSource
						? ""
						: `${cropFilter(crop, layer.sourceCropTrack, scene.startSec)},`;
					parts.push(
						`${sourceLabels[layerIndex]}${cropPrefix}${footageScale(layer.destination)}${outputLabels[layerIndex]}`,
					);
				});
				parts.push(
					`${outputLabels.join("")}vstack=inputs=2,setsar=1,format=yuv420p${sceneOutput}`,
				);
				return;
			}

			if (
				backgroundLayer?.fill.kind === "color" &&
				layers.length === 1 &&
				!layers[0]!.mask
			) {
				const layer = layers[0]!;
				parts.push(
					`${trimLabel}${cropFilter(layer.sourceCrop, layer.sourceCropTrack, scene.startSec)},` +
						`${footageScale(layer.destination)},setsar=1,` +
						`pad=${target.canvas.width}:${target.canvas.height}:` +
						`${layer.destination.x}:${layer.destination.y}:` +
						`color=${backgroundLayer.fill.color.replace("#", "0x")},` +
						`format=yuv420p${sceneOutput}`,
				);
				return;
			}

			const baseSource = `[composition_scene_${sceneIndex}_base_src]`;
			const layerSources = layers.map(
				(_, layerIndex) =>
					`[composition_scene_${sceneIndex}_layer_${layerIndex}_src]`,
			);
			let composite = `[composition_scene_${sceneIndex}_base]`;
			if (backgroundLayer?.fill.kind === "blur") {
				parts.push(
					`${trimLabel}split=${layers.length + 1}${baseSource}${layerSources.join("")}`,
					`${baseSource}${blurredCoverBase(target.canvas, backgroundLayer.fill.sigmaPx)}${composite}`,
				);
			} else if (backgroundLayer?.fill.kind === "image") {
				const backgroundInput = imageBackgroundInputs.get(sceneIndex);
				if (!backgroundInput) {
					throw new Error("clip_composition_background_input_missing");
				}
				// The image is drawn over the scene's own frames, so the backdrop
				// keeps the source frame clock; overlay repeats its one frame.
				const canvas = `[composition_scene_${sceneIndex}_canvas]`;
				const image = `[composition_scene_${sceneIndex}_background_image]`;
				parts.push(
					`${trimLabel}split=${layers.length + 1}${baseSource}${layerSources.join("")}`,
					`${baseSource}scale=${target.canvas.width}:${target.canvas.height}${canvas}`,
					`${backgroundInput}trim=end_frame=1,scale=${target.canvas.width}:${target.canvas.height}:` +
						`force_original_aspect_ratio=increase,crop=${target.canvas.width}:` +
						`${target.canvas.height},format=yuv420p${image}`,
					`${canvas}${image}overlay=0:0:eof_action=repeat${composite}`,
				);
			} else {
				const backgroundColor =
					backgroundLayer?.fill.kind === "color" ? backgroundLayer.fill.color : "#000000";
				parts.push(
					`${trimLabel}split=${layers.length + 1}${baseSource}${layerSources.join("")}`,
					`${baseSource}scale=${target.canvas.width}:${target.canvas.height},` +
						`drawbox=x=0:y=0:w=iw:h=ih:color=${backgroundColor.replace("#", "0x")}:` +
						`t=fill${composite}`,
				);
			}
			layers.forEach((layer, layerIndex) => {
				const crop = layer.sourceCrop;
				const layerOutput = `[composition_scene_${sceneIndex}_layer_${layerIndex}]`;
				const scaled = `${layerSources[layerIndex]}${cropFilter(crop, layer.sourceCropTrack, scene.startSec)},${footageScale(layer.destination)}`;
				if (layer.mask) {
					const square = `[composition_scene_${sceneIndex}_layer_${layerIndex}_square]`;
					const mask = `[composition_scene_${sceneIndex}_layer_${layerIndex}_mask]`;
					parts.push(`${scaled},format=rgba${square}`, ...roundedCornerParts(layer, square, mask, layerOutput));
				} else parts.push(`${scaled}${layerOutput}`);
				const next =
					layerIndex === layers.length - 1
						? sceneOutput
						: `[composition_scene_${sceneIndex}_composite_${layerIndex}]`;
				const final =
					layerIndex === layers.length - 1 ? ",setsar=1,format=yuv420p" : "";
				parts.push(
					`${composite}${layerOutput}overlay=${layer.destination.x}:${layer.destination.y}:` +
						`shortest=1:format=auto${final}${next}`,
				);
				composite = next;
			});
		});

		if (hasInsertedScenes) {
			const sequence = compileInsertedSceneSequence({
				plan: input.plan,
				targetId: input.targetId,
				compiledSourceScenes: new Map(
					target.scenes.map((scene, index) => [scene.id, sceneOutputs[index]!]),
				),
				outputLabel: baseOutputLabel,
				trailingChain:
					brollInputs.length === 0 ? input.trailingChain : undefined,
				fps: input.fps,
				hdrAssets: input.hdrAssets,
				resolvedSceneAssets: input.resolvedSceneAssets,
				resolvedSceneFonts: input.resolvedSceneFonts,
				sceneInputStartIndex: input.sceneInputStartIndex,
				videoClockIsEdited: input.videoClockIsEdited,
			});
			parts.push(...sequence.filterParts);
		} else if (sceneOutputs.length === 1) {
			parts.push(
				`${sceneOutputs[0]}format=yuv420p${baseSuffix}${baseOutputLabel}`,
			);
		} else if (input.videoClockIsEdited) {
			parts.push(
				...layScenesOnEditedClock({
					scenes: target.scenes,
					labels: sceneOutputs,
					durationSec: input.plan.editedDurationSec,
					output: `format=yuv420p${baseSuffix}${baseOutputLabel}`,
				}),
			);
		} else {
			// Camera scenes partition one continuous, constant-rate source. Concat
			// can give a one-frame segment zero duration, so output frame syncing
			// drops frames at repeated timestamps. Restore that source clock from
			// frame ordinals.
			parts.push(
				`${sceneOutputs.join("")}concat=n=${sceneOutputs.length}:v=1:a=0,` +
					`setpts=N/(${generatedFrameRate(input.fps)})/TB,format=yuv420p${baseSuffix}${baseOutputLabel}`,
			);
		}
		return finalize({
			filterParts: parts,
			backgroundImageInputRequired: imageBackgroundSceneIndexes.length > 0,
		});
	}
}

/** The sample rate of each scene's silent length; atrim cuts it to the sample. */
const SCENE_LENGTH_SAMPLE_RATE = 48000;

/**
 * Lays scenes end to end on the edited clock, every frame at its planned time.
 * A cut leaves kept frames a fraction of a frame off the frame grid; the cut
 * render's trailing chain (`cutFrameGridChain`) then puts them on the grid once,
 * holding or dropping a frame where those fractions add up, so the picture
 * keeps the length of the cut audio. Concat alone cannot carry
 * that: it starts each segment where the last one's final frame plus its mean
 * frame spacing falls. A scene then loses the time before its first frame, and
 * a cut joined at a scene edge loses its gap.
 *
 * Each scene keeps its frames' time from its own start, and a silent companion
 * exactly the scene's planned length sets where the next segment begins:
 * concat ends a segment where its later stream ends, and the picture runs one
 * clip length early through concat, so the companion is always the later one.
 */
function layScenesOnEditedClock(input: {
	scenes: readonly { startSec: number; endSec: number }[];
	labels: readonly string[];
	durationSec: number;
	output: string;
}): string[] {
	const early = input.durationSec.toFixed(6);
	const sample = (sec: number) => Math.round(sec * SCENE_LENGTH_SAMPLE_RATE);
	const parts: string[] = [];
	let segments = "";
	input.scenes.forEach((scene, index) => {
		const picture = `[composition_scene_${index}_early]`;
		const length = `[composition_scene_${index}_length]`;
		parts.push(
			`${input.labels[index]}settb=AVTB,setpts=PTS-${early}/TB${picture}`,
			`anullsrc=r=${SCENE_LENGTH_SAMPLE_RATE}:cl=mono,` +
				`atrim=end_sample=${sample(scene.endSec) - sample(scene.startSec)}${length}`,
		);
		segments += picture + length;
	});
	parts.push(
		`${segments}concat=n=${input.scenes.length}:v=1:a=1[composition_scenes_laid][composition_scene_lengths]`,
		"[composition_scene_lengths]anullsink",
		`[composition_scenes_laid]setpts=PTS+${early}/TB,${input.output}`,
	);
	return parts;
}

/** The scene's own source as a blurred, cover-fit backdrop. Blurring at a
 * quarter of the canvas keeps a large sigma cheap; scaling back up adds no
 * visible detail because the blur already removed it. */
function blurredCoverBase(
	canvas: { width: number; height: number },
	sigmaPx: number,
): string {
	const cover = (width: number, height: number) =>
		`scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;
	if (sigmaPx === 0) return `${cover(canvas.width, canvas.height)},setsar=1`;
	const quarter = (size: number) => Math.max(2, Math.round(size / 8) * 2);
	return (
		`${cover(quarter(canvas.width), quarter(canvas.height))},` +
		`gblur=sigma=${(sigmaPx / 4).toFixed(3)},` +
		`scale=${canvas.width}:${canvas.height},setsar=1`
	);
}

interface BackgroundPlan {
	mode: "color" | "image";
	color: string;
	imagePath: string | null;
}

interface LogoOverlay {
	filePath: string;
	ref: string;
	position: BrandTemplateSnapshot["logoPosition"];
	opacity: number;
	scalePct: number;
}

export interface ClipCompositionCommandInput {
	sourcePath: string;
	outputPath: string;
	startSec: number;
	endSec: number;
	/** Where a variable-rate source's grid video input starts decoding
	 *  (`resolveSourceFrameGridSeek`; never after `startSec`). Absent reads the
	 *  source from its start, which is always correct and slower. Ordinary
	 *  sources ignore it. */
	gridSeekSec?: number;
	source: WorkerMediaInspection;
	plan: ClipCompositionPlan;
	targetId: string;
	audio: BoundCompositionAudioRenderRequest;
	encoder: CompositionEncoder;
	cutPlan?: ClipCutPlan | null;
	/** Set only by a corrective re-encode of a mix whose decoded peak exceeded
	 *  full scale (`render-mix-peak.ts`): the limiter ceiling, linear. Unset
	 *  keeps every argument byte-identical. */
	mixPeakCeiling?: number;
	assets: {
		subtitlePath: string | null;
		/** The target's Text Layer script; absent or null when it has none. */
		textAssPath?: string | null;
		/** The target's Motion Graphic script; absent or null when it has none. */
		motionStage?: MotionGraphicStage | null;
		logo?: LogoOverlay | null;
		/** Downloaded Media Overlay files by the plan's `sourceRef`: exactly the files this target's layers read. */
		mediaOverlays?: Readonly<Record<string, MediaOverlayFile>>;
		/** An animated image's frame sequence for each of this target's animated slices, by layer id (`prepareAnimatedSequences`). */
		mediaOverlaySequences?: Readonly<Record<string, AnimatedFrameSequence>>;
		background?: BackgroundPlan | null;
		broll?: Readonly<Record<string, string>>;
		/** HDR optional video assets by asset ref (`hdrColorOf` of each one's
		 *  inspection); SDR assets are left out. */
		hdr?: Readonly<Record<string, HdrColor>>;
		scenes?: Readonly<
			Record<
				string,
				ResolvedSceneAsset
			>
		>;
		fonts?: Readonly<Record<string, string>>;
 captionFontsDirectory?: string;
	/** libass fonts for the Text Layer script: the vendored faces and the uploads it draws (default: the vendored faces). */
	textFontsDirectory?: string;
	};
}

/** Compile one target from its authoritative plan and resolved render facts. */
export function compileClipCompositionCommand(
	input: ClipCompositionCommandInput,
): string[] {
	const target = input.plan.targets.find(
		(candidate) => candidate.id === input.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	const params = {
		sourcePath: input.sourcePath,
		outputPath: input.outputPath,
		startSec: input.startSec,
		endSec: input.endSec,
		gridSeekSec: input.gridSeekSec ?? 0,
		aspectRatio: target.aspectRatio,
		probe: input.source,
		composition: { plan: input.plan, targetId: input.targetId },
		audio: input.audio,
		encoder: input.encoder,
		cutPlan: input.cutPlan,
		mixPeakCeiling: input.mixPeakCeiling,
		subtitlePath: input.assets.subtitlePath,
		textAssPath: input.assets.textAssPath ?? null,
		motionStage: input.assets.motionStage ?? null,
		logo: input.assets.logo,
		mediaOverlayFiles: input.assets.mediaOverlays,
		mediaOverlaySequences: input.assets.mediaOverlaySequences,
		background: input.assets.background,
		resolvedSceneAssets: input.assets.scenes,
		hdrAssets: input.assets.hdr,
		resolvedSceneFonts: input.assets.fonts,
 captionFontsDirectory: input.assets.captionFontsDirectory,
		...(input.assets.textFontsDirectory ? { textFontsDirectory: input.assets.textFontsDirectory } : {}),
	};
	if (!input.source.hasVideo)
		return buildAudiogramArgs({
			...params,
			clipDurationSec: input.plan.editedDurationSec,
		});
	if (input.assets.broll && Object.keys(input.assets.broll).length > 0)
		return buildBrollVideoArgs({
			...params,
			resolvedBrollAssets: input.assets.broll,
		});
	return buildSingleVideoArgs(params);
}

class CompositionCommandFailure extends WorkflowFailure {
	constructor(
		code: string,
		message: string,
		disposition: "retryable" | "permanent" = "retryable",
	) {
		super(code, disposition, message);
	}
}

type SourceProbe = WorkerMediaInspection;
const aspectRatioConfig = new Map(
	clipAspectRatioOptions.map((option) => [option.value, option]),
);
const HTTP_SOURCE_RECONNECT_HTTP_ERROR_CODES = "429,500,502,503,504";
function isHttpSource(input: string): boolean {
	return /^https?:\/\//i.test(input);
}

export function httpSourceInputArgs(input: string): string[] {
	if (!isHttpSource(input)) return [];
	return [
		"-reconnect",
		"1",
		"-reconnect_streamed",
		"1",
		"-reconnect_on_network_error",
		"1",
		"-reconnect_on_http_error",
		HTTP_SOURCE_RECONNECT_HTTP_ERROR_CODES,
		"-reconnect_delay_max",
		"10",
		"-rw_timeout",
		String(HTTP_SOURCE_RW_TIMEOUT_US),
	];
}

/** The target's burned captions: the ASS script with the emoji layer above the
 *  captions, the glyph fallback notices, and what had to be left out (code
 *  points no pinned face draws, emojis with no art or room). `omitCodePoints`
 *  forces further code points out of the text. */
export function compileCompositionPlanCaptions(
	plan: ClipCompositionPlan,
	targetId: string,
 fonts?: RenderBrandFonts,
	omitCodePoints?: ReadonlySet<number>,
	/** The render's frame rate: Scene Style captions are written for its frame times (default 30). */
	fps?: number,
	/** The plan's emoji art, preloaded (`loadPlanCaptionEmojiArt`). */
	emojiArt?: CaptionEmojiArtMap,
): CaptionTrack {
	const target = plan.targets.find((candidate) => candidate.id === targetId);
	if (!target) throw new Error("clip_composition_target_missing");
	return renderCaptionTrack({
 fonts,
		omitCodePoints,
		layers: target.visualLayers.filter(
			(layer): layer is CompositionCaptionVisualLayer =>
				layer.kind === "caption",
		),
		canvas: target.canvas,
		...(fps && fps > 0 ? { fps } : {}),
		...(emojiArt ? { emojiArt } : {}),
		// Hide-captions ranges cut a Scene Style's pieces too, so exit tails never paint inside one.
		insertedScenes: captionSceneCutRanges(target),
		endSec: plan.editedDurationSec,
	});
}
/** #RRGGBB -> 0xRRGGBB for the ffmpeg `color` / `showwaves` filters. */
function hexToFfmpegRgb(hex: string): string {
	return `0x${hex.replace("#", "").slice(0, 6)}`;
}

interface CutConcatResult {
	filterParts: string[];
	/** Label (with brackets, e.g. "[vcat]") every downstream video filter must
	 *  read from instead of the raw source input. */
	videoLabel: string | null;
	/** Label (with brackets) every downstream audio filter must read from
	 *  instead of the raw source input, or null when `includeAudio` was false. */
	audioLabel: string | null;
}

/**
 * Builds the cut/concat prefix of the filter graph for a clip's kept source
 * segments (vizard-parity.md Phase B step 7). Video keeps source-frame PTS
 * after selecting retained intervals, then subtracts deleted time. Audio
 * trims and concatenates the same intervals into its edited-time stream.
 * BEFORE crop/scale, captions, text layers, logo, transitions, music, gain,
 * or fades, so every one of those sees one continuous video/audio pair and
 * needs no cut-awareness of its own.
 *
 * Returns `null` when `cutPlan.isUncut` — callers MUST fall back to
 * referencing the raw input labels directly (`[0:v]` / `[0:a:0]`) in that
 * case, which is what keeps the single-segment path byte-identical to
 * pre-cut-concat renders (no filter-graph changes at all for the common
 * no-deletions case).
 *
 * Bounds are clip-relative, on the seek-relative source clock (see
 * the source clock note on `compileCompositionPlanVideo`). Video is not rebased to its first decoded frame, and each
 * kept fragment keeps its source PTS: resetting either would discard a
 * fraction of a frame at every edit against the planned camera cuts.
 */
export function buildCutConcatFilter(params: {
	cutPlan: ClipCutPlan;
	clipStartSec: number;
	/** Default true — set false for the audio-only audiogram path, which has
	 *  no `[0:v]` stream to trim. */
	includeVideo?: boolean;
	includeAudio: boolean;
	videoInputRef?: string;
	audioInputRef?: string;
	videoOutLabel?: string;
	audioOutLabel?: string;
}): CutConcatResult | null {
	if (params.cutPlan.isUncut) return null;

	const includeVideo = params.includeVideo ?? true;
	const segments = params.cutPlan.segments;
	const videoInputRef = params.videoInputRef ?? "[0:v]";
	const audioInputRef = params.audioInputRef ?? "[0:a:0]";
	const videoOutLabel = params.videoOutLabel ?? "[vcat]";
	const audioOutLabel = params.audioOutLabel ?? "[acat]";

	const filterParts: string[] = [];
	const aLabels: string[] = [];
	if (includeVideo) {
		const kept = segments.map((segment) => {
			const start = (segment.sourceStartSec - params.clipStartSec).toFixed(6);
			const end = (segment.sourceEndSec - params.clipStartSec).toFixed(6);
			return `gte(t,${start})*lt(t,${end})`;
		});
		let previousRemovedSec = 0;
		let deletionStartSec = 0;
		const removed = segments.flatMap((segment) => {
			const start = segment.sourceStartSec - params.clipStartSec;
			const removedSec = start - segment.editedStartSec;
			const gap = removedSec - previousRemovedSec;
			previousRemovedSec = removedSec;
			const deletedFrom = deletionStartSec;
			deletionStartSec = segment.sourceEndSec - params.clipStartSec;
			return Math.abs(gap) < 0.000001
				? []
				: [`if(gte(T,${start.toFixed(6)}),${gap.toFixed(6)},max(0,T-${deletedFrom.toFixed(6)}))`];
		});
		// Rebuilding each kept fragment from zero loses the fractional frame
		// remainder at every edit. Preserve source PTS and subtract only deleted
		// time, so a camera frame and its edited-time crop still share a clock.
		// A kept frame is never inside a deletion, so it loses exactly each
		// earlier deletion's length. The end of the stream can be: a read that
		// stops inside a deletion ends where that deletion starts on the edited
		// clock, so the frame grid cannot hold its last frame to the full length.
		filterParts.push(
			`${videoInputRef}settb=AVTB,select='${kept.join("+")}',` +
				`setpts='PTS-(${removed.join("+") || "0"})/TB'${videoOutLabel}`,
		);
	}

	segments.forEach((segment, index) => {
		const start = (segment.sourceStartSec - params.clipStartSec).toFixed(3);
		const end = (segment.sourceEndSec - params.clipStartSec).toFixed(3);

		if (params.includeAudio) {
			const aLabel = `aseg${index}`;
			filterParts.push(
				`${audioInputRef}atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS${cutJoinFades(Number(end) - Number(start), index, segments.length)}[${aLabel}]`,
			);
			aLabels.push(`[${aLabel}]`);
		}
	});

	if (segments.length === 1) {
		if (params.includeAudio) filterParts.push(`${aLabels[0]}acopy${audioOutLabel}`);
		return {
			filterParts,
			videoLabel: includeVideo ? videoOutLabel : null,
			audioLabel: params.includeAudio ? audioOutLabel : null,
		};
	}

	if (params.includeAudio) {
		filterParts.push(`${aLabels.join("")}concat=n=${segments.length}:v=0:a=1${audioOutLabel}`);
	}
	return { filterParts, videoLabel: includeVideo ? videoOutLabel : null, audioLabel: params.includeAudio ? audioOutLabel : null };
}

/** Length of the fade on each side of an audio cut join. Joining two
 *  segments mid-waveform steps the signal and clicks; a few milliseconds of
 *  fade is inaudible as a fade and removes the step. */
export const CUT_JOIN_FADE_SEC = 0.005;

/** Fades for one kept audio segment: out before every join, in after it.
 *  The clip's own first and last samples stay untouched, as does every
 *  duration (afade only scales samples). `durationSec` is the trimmed
 *  length, from the same rounded bounds `atrim` uses. */
function cutJoinFades(durationSec: number, index: number, count: number): string {
	if (count < 2) return "";
	const fadeSec = Math.min(CUT_JOIN_FADE_SEC, durationSec / 2);
	const fades: string[] = [];
	if (index > 0) fades.push(`afade=t=in:st=0:d=${fadeSec.toFixed(6)}`);
	if (index < count - 1) fades.push(`afade=t=out:st=${(durationSec - fadeSec).toFixed(6)}:d=${fadeSec.toFixed(6)}`);
	return fades.length ? `,${fades.join(",")}` : "";
}

const ALIGNED_SOURCE_AUDIO_LABEL = "[composition_source_audio_clock]";
const AAC_FRAME_SAMPLES = 1024;

/** A source can end its picture slightly before its audio/container ends.
 * Repair at most 100 ms of measured stream-end skew before cuts and splits.
 * Larger missing picture intervals remain invalid. The last frame
 * covers the admitted source window. A truncated read still falls short by
 * the same amount; this must never pad an unknown read up to the whole plan. */
function alignSourceVideoTail(params: {
	probe: SourceProbe;
	startSec: number;
	endSec: number;
	/** The source video's input label: `[0:v]`, or the grid's own input. */
	videoInput: string;
}): { filterParts: string[]; label: string } | null {
	const { probe } = params;
	const video = probe.facts?.videos[0];
	if (!probe.hasVideo || !video || probe.durationSec == null || params.endSec > probe.durationSec + 0.000001) return null;
	const videoEnd = video.endTimeSec ??
		(video.startTimeSec != null && video.durationSec != null ? video.startTimeSec + video.durationSec : null);
	if (videoEnd == null) return null;
	const origin = probe.facts?.format.startTimeSec ?? video.startTimeSec ?? 0;
	const sourceEnd = videoEnd - origin;
	const rate = renderOutputFrameRate(probe);
	const tailSec = params.endSec - sourceEnd;
	if (params.startSec >= sourceEnd || tailSec > 0.1 || tailSec <= rate.denominator / rate.numerator + 0.000002) return null;
	const label = "[composition_source_video_tail]";
	return { label, filterParts: [`${params.videoInput}tpad=stop_mode=clone:stop_duration=${tailSec.toFixed(6)}${label}`] };
}

/**
 * Lays the source's dialogue on the clip's own clock when the inspected audio
 * stream demonstrably misses part of the clip window. FFmpeg keeps each
 * stream's own timestamps, but every `atrim` + `asetpts=PTS-STARTPTS` stage
 * below (cuts, scene sources, the mix) restarts the clock at the first sample
 * it sees: audio that begins late then plays early, and audio that ends early
 * ends the whole mix (`-shortest`) or shifts every later cut segment.
 *
 * `aresample=async=1:first_pts=0` fills the missing lead with silence (the
 * first sample keeps its time), `apad` fills the missing tail up to the window
 * and async compensation fills larger timestamp gaps, so the planned video
 * length stays authoritative. A hole in the stream's own timestamps inside the
 * window (`probe.audioGaps`, from a bounded packet scan) takes the same branch
 * with a lower hard-compensation threshold. A track that covers the window
 * within one video frame at the start and one video frame plus one AAC packet
 * at the end (the tolerance of output validation), with no such hole, is
 * untouched: same args, same samples.
 * Without header facts, or where the picture itself ends before the window,
 * nothing is claimed, so nothing changes.
 */
function alignSourceAudioClock(params: {
	probe: SourceProbe;
	startSec: number;
	endSec: number;
}): { filterParts: string[]; label: string } | null {
	const { probe } = params;
	const audio = probe.facts?.audios[0];
	if (!probe.hasAudio || !audio) return null;
	const windowSec = params.endSec - params.startSec;
	if (!(windowSec > 0)) return null;
	const frameSec = 1 / (probe.fps > 0 ? probe.fps : 30);
	const containerStart =
		probe.facts?.format.startTimeSec ??
		Math.min(
			...[audio.startTimeSec, probe.facts?.videos[0]?.startTimeSec].filter(
				(value): value is number => value != null,
			),
		);
	const origin = Number.isFinite(containerStart) ? containerStart : 0;
	const leadSec =
		audio.startTimeSec == null ? 0 : audio.startTimeSec - origin - params.startSec;
	const endAbsolute =
		audio.endTimeSec ??
		(audio.startTimeSec != null && audio.durationSec != null
			? audio.startTimeSec + audio.durationSec
			: null);
	// The planned video length is authoritative only where the video exists. A
	// window past the end of the picture is the source-end defect, not audio.
	const video = probe.facts?.videos[0];
	const videoEnd =
		video?.endTimeSec ??
		(video?.startTimeSec != null && video.durationSec != null
			? video.startTimeSec + video.durationSec
			: null);
	if (videoEnd == null || params.endSec - (videoEnd - origin) > frameSec) {
		return null;
	}
	const packetSec = AAC_FRAME_SAMPLES / (audio.sampleRate ?? 48000);
	const tailSec =
		endAbsolute == null ? 0 : params.endSec - (endAbsolute - origin);
	const gaps = probe.audioGaps;
	if (leadSec <= frameSec && tailSec <= frameSec + packetSec && !gaps) return null;
	// `async=1` alone fills a hole only past aresample's 0.1 s hard-compensation
	// threshold; a hole of more than one audio frame is already out of sync.
	const holes = gaps ? `:min_hard_comp=${gaps.frameSec.toFixed(6)}` : "";
	return {
		label: ALIGNED_SOURCE_AUDIO_LABEL,
		filterParts: [
			`[0:a:0]aresample=async=1${holes}:first_pts=0,apad=whole_dur=${windowSec.toFixed(3)}${ALIGNED_SOURCE_AUDIO_LABEL}`,
		],
	};
}

function buildAudioFadeChain(
	fades: BoundCompositionAudioRenderRequest["outputFades"],
) {
	const fadeInDuration = fades.fadeIn.endSec - fades.fadeIn.startSec;
	const fadeOutDuration = fades.fadeOut.endSec - fades.fadeOut.startSec;
	const fadeInStart =
		fades.fadeIn.startSec === 0 ? "0" : fades.fadeIn.startSec.toFixed(3);
	return `afade=t=in:st=${fadeInStart}:d=${fadeInDuration.toFixed(3)},afade=t=out:st=${fades.fadeOut.startSec.toFixed(3)}:d=${fadeOutDuration.toFixed(3)}`;
}

/**
 * Builds a gain filter fragment for the source/dialogue track from
 * `studioEdits.sourceAudio`, or `null` when it's a no-op (unity gain, not
 * muted) — callers must skip appending it entirely in that case (the "unity
 * fast path") so untouched clips keep producing the exact same filter graph
 * they always have.
 */
function buildSourceGainFilter(
	audio: Pick<BoundCompositionAudioRenderRequest, "source" | "censors">,
): string | null {
	const sourceAudio = audio.source;
	const censorWindows = audio.censors
		.map(
			(censor) =>
				`between(t,${censor.startSec.toFixed(6)},${censor.endSec.toFixed(6)})`,
		)
		.join("+");
	if (censorWindows) {
		const gain = sourceAudio.muted ? 0 : sourceAudio.gain;
		return `aeval=exprs='if(${censorWindows},0,val(ch)*${gain.toFixed(6)})':c=same`;
	}
	if (sourceAudio.muted) return "volume=0.000";
	if (sourceAudio.gain === 1) return null;
	return `volume=${sourceAudio.gain.toFixed(3)}`;
}

/**
 * The dialogue-only (no music) audio chain: optional source gain/mute, then
 * the fixed boundary click-guard fade. Used by every build*Args call site
 * that has source audio and no music track to mix in.
 */
function buildDialogueAudioFilter(
	audio: BoundCompositionAudioRenderRequest,
): string {
	const gainFilter = buildSourceGainFilter(audio);
	const fadeChain = buildAudioFadeChain(audio.outputFades);
	return gainFilter ? `${gainFilter},${fadeChain}` : fadeChain;
}

function buildCensorBeepAudioFilter(params: {
	censor: Extract<
		BoundCompositionAudioRenderRequest["censors"][number],
		{ treatment: "beep" }
	>;
	clipDurationSec: number;
	label: string;
}): string {
	const durationSec = params.censor.endSec - params.censor.startSec;
	const fadeOutStartSec = Math.max(0, durationSec - params.censor.fadeOutSec);
	const prefix = params.label.replace(/[[\]]/g, "");
	const toneLabel = `[${prefix}_tone]`;
	const delayedLabel = `[${prefix}_delayed]`;
	// FFmpeg's sine source emits at 1/8 peak amplitude. Compensate here so
	// levelDb means the same thing in export as it does in the Web Audio preview.
	const ffmpegSineSourcePeak = 1 / 8;
	const tone = [
		`sine=frequency=${params.censor.frequencyHz}:sample_rate=48000:duration=${durationSec.toFixed(6)}`,
		`volume=${(params.censor.gain / ffmpegSineSourcePeak).toFixed(6)}`,
		`afade=t=in:st=0:d=${params.censor.fadeInSec.toFixed(6)}`,
		`afade=t=out:st=${fadeOutStartSec.toFixed(6)}:d=${params.censor.fadeOutSec.toFixed(6)}`,
	].join(",");
	const delayed =
		params.censor.startSec > 0
			? `anullsrc=channel_layout=mono:sample_rate=48000:d=${params.censor.startSec.toFixed(6)}[${prefix}_silence];${tone}${toneLabel};[${prefix}_silence]${toneLabel}concat=n=2:v=0:a=1${delayedLabel}`
			: `${tone}${delayedLabel}`;
	return `${delayed};${delayedLabel}${[
		"apad",
		`atrim=duration=${Math.max(0.1, params.clipDurationSec).toFixed(3)}`,
		"asetpts=PTS-STARTPTS",
	].join(",")}${params.label}`;
}

/**
 * User-configured fade in/out of one Music Block (0-5s each), as `afade`
 * filters on that block's own branch, additive to (not a replacement for)
 * the fixed click-guard chain on the final mixed track.
 *
 * The plan's fade ranges are absolute clip seconds inside the block's
 * `activeRange` and were clamped by the shared `resolveMusicFadeWindows`
 * policy against the BLOCK length (so a long fade-in plus fade-out scales
 * down instead of overlapping, exactly as the Studio preview does). They are
 * made block-relative here because the fades run BEFORE `adelay`, while the
 * branch still starts at 0.
 */
function buildMusicUserFadeSuffix(
	music: BoundCompositionAudioRenderRequest["music"][number],
): string {
	const parts: string[] = [];
	const blockStartSec = music.activeRange.startSec;
	const fadeInSec = music.fades.fadeIn.endSec - music.fades.fadeIn.startSec;
	const fadeOutSec = music.fades.fadeOut.endSec - music.fades.fadeOut.startSec;
	if (fadeInSec > 0) {
		const startSec = Math.max(0, music.fades.fadeIn.startSec - blockStartSec);
		parts.push(
			`afade=t=in:st=${startSec === 0 ? "0" : startSec.toFixed(3)}:d=${fadeInSec.toFixed(3)}`,
		);
	}
	if (fadeOutSec > 0) {
		const startSec = Math.max(0, music.fades.fadeOut.startSec - blockStartSec);
		parts.push(
			`afade=t=out:st=${startSec.toFixed(3)}:d=${fadeOutSec.toFixed(3)}`,
		);
	}
	return parts.length ? `,${parts.join(",")}` : "";
}

/**
 * One-shot SFX branch (vizard-parity.md "Music/SFX library" —
 * `studioSfxPlacementSchema`): `adelay` pads the branch with silence so
 * playback starts at `startSec` (EDITED-timeline seconds, same convention
 * the schema uses), then `atrim=duration=D` bounds it to the clip's own end
 * so a placement near the tail never rings past it. `all=1` delays every
 * channel by the same amount regardless of the source's channel count —
 * `adelay`'s default (`all=0`) requires one delay value per channel, so a
 * mono SFX file would only delay its first channel and leave the rest
 * unaffected. Never loops (one-shot, unlike music) — callers must not pass
 * `-stream_loop` on this input.
 *
 * `apad` runs BEFORE `atrim`, not after: `atrim=duration=D` is a MAX bound,
 * not a pad — a stream shorter than D (the common case: `adelay` + a
 * short one-shot SFX file, no infinite loop backing it the way music has)
 * simply ends early, and `atrim` does nothing to extend it. Without `apad`,
 * this branch's real output duration is `startSec` + the SFX file's own
 * length, which can be far shorter than the clip. Downstream, `amix
 * duration=first`/`-shortest` anchor on whichever branch is SHORTEST when
 * there's no dialogue branch to anchor on (e.g. a silent source, the SFX
 * branch alone) — an unpadded short SFX branch silently truncated the WHOLE
 * encode to its own length, dropping every later placement and however much
 * of the clip followed. `apad` pads the branch with silence indefinitely so
 * `atrim=duration=D` always has enough stream to cut down TO exactly D,
 * restoring the invariant `buildAudioMixFilter`'s own doc comment already
 * assumed every branch honored.
 */
function buildSfxAudioFilter(params: {
	sfxInputIndex: number;
	sfx: BoundCompositionAudioRenderRequest["soundEffects"][number];
	clipDurationSec: number;
	label: string;
}): string {
	const duration = Math.max(0.1, params.clipDurationSec);
	const delayMs = Math.max(
		0,
		Math.round(params.sfx.activeRange.startSec * 1000),
	);
	return `[${params.sfxInputIndex}:a]adelay=${delayMs}:all=1,volume=${params.sfx.gain.toFixed(3)},atrim=duration=${params.sfx.activeRange.endSec.toFixed(3)},apad,atrim=duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS${params.label}`;
}

/**
 * One Music Block branch. The input is `-stream_loop -1`'d, so the track
 * repeats forever and the block cuts exactly its own length out of it:
 *
 *   atrim(in-point, block length) -> reset clock -> gain -> block-relative
 *   user fades -> adelay (to the block's start on the clip) + re-clock ->
 *   apad -> atrim(clip length) -> ducking
 *
 * The user fades come BEFORE `adelay`, where the branch still starts at 0,
 * so their `st` is block-relative. The ducking windows are clip time, so the
 * ducking expression comes AFTER `adelay`, when `t` is clip time again.
 * `apad` runs before the final `atrim` for the reason `buildSfxAudioFilter`
 * documents: `atrim=duration` is a maximum, so the branch has to be padded
 * with silence first or it ends at the block's end and, with no dialogue to
 * anchor `amix duration=first`, would truncate the whole encode. A block
 * that starts at the clip start needs no `adelay`.
 */
function buildMusicAudioFilter(params: {
	musicInputIndex: number;
	music: BoundCompositionAudioRenderRequest["music"][number];
	clipDurationSec: number;
	label: string;
}): string {
	const { music } = params;
	const blockDurationSec = music.activeRange.endSec - music.activeRange.startSec;
	const delayMs = Math.max(0, Math.round(music.activeRange.startSec * 1000));
	// `adelay` emits its first frames without timestamps after a non-zero
	// in-point (measured on ffmpeg 7.1: `atrim=start=1.5` -> `adelay` yields
	// NOPTS frames, and the clip-length `atrim` then drops the delay and cuts
	// the branch short). Re-clocking by sample count fixes the branch's clock,
	// which is also what the ducking expression's `t` reads.
	const delay =
		delayMs > 0 ? `,adelay=${delayMs}:all=1,asetpts=N/SR/TB` : "";
	return `[${params.musicInputIndex}:a]atrim=start=${music.sourceStartSec.toFixed(3)}:duration=${blockDurationSec.toFixed(3)},asetpts=PTS-STARTPTS,volume=${music.gain.toFixed(3)}${buildMusicUserFadeSuffix(music)}${delay},apad,atrim=duration=${params.clipDurationSec.toFixed(3)}${buildMusicDuckingSuffix(music)}${params.label}`;
}

/**
 * Ducking automation suffix for a Music Block branch (vizard-parity.md
 * "Music/SFX library" — `studioMusicSchema.ducking`): a single-quoted
 * ffmpeg `volume=` expression, same quoting technique as
 * `enable='between(t,...)'` elsewhere in this file, so the commas inside
 * `buildDuckingVolumeExpression`'s `if(...)`/`between(...)` calls don't get
 * misread as filter-chain separators. The windows are CLIP time, so this runs
 * AFTER the block's `adelay` (when `t` is clip time again), never before it.
 * `""` (no-op, byte-identical output) whenever `duckingWindows` is
 * absent/empty — the common case for every clip that isn't using ducking.
 */
function buildMusicDuckingSuffix(
	music: BoundCompositionAudioRenderRequest["music"][number],
): string {
	if (!music.ducking.enabled || music.ducking.windows.length === 0) return "";
	const expr = buildDuckingVolumeExpression([...music.ducking.windows], {
		duckedGainFraction: music.ducking.duckedGainFraction,
		attackSec: music.ducking.attackSec,
		releaseSec: music.ducking.releaseSec,
	});
	return expr ? `,volume='${expr}':eval=frame` : "";
}

/**
 * The corrective mix limiter (render-mix-peak.ts): a brick-wall at the given
 * ceiling (0.95, then lower tiers) with automatic level boost disabled. `alimiter` delays its output by its 5 ms
 * lookahead, so the mix is padded by that much first and the delay is trimmed
 * off the front afterwards; dialogue keeps its onset and the stream its
 * length. The measured delay is `floor(rate * 0.005) - 1` samples (239 at
 * 48 kHz); `atrim` rounds its start to the nearest sample, and 0.004972 s
 * lands on that count at 32, 44.1 and 48 kHz (one sample early below that).
 */
function mixPeakLimiterFilter(ceiling: number): string {
	return `apad=pad_dur=0.005,alimiter=limit=${ceiling.toFixed(3)}:level=disabled,atrim=start=0.004972,asetpts=PTS-STARTPTS`;
}

/**
 * The single audio-mixing choke point for every render path that has music
 * and/or one-shot SFX active (see call sites in `buildSingleVideoArgs`,
 * `buildBrollVideoArgs`, `buildAudiogramArgs`) — generalizes what used to be
 * a fixed dialogue+music 2-input `amix` into dialogue (0 or 1 branch) +
 * music (0 or 1 branch) + SFX (0-20 branches), mixed in that order so
 * `duration=first` stays anchored on the dialogue branch whenever dialogue
 * is present. Every branch is built to be EXACTLY `clipDurationSec` long
 * before the mix, so `duration=first` is a formality (all branches already
 * share one duration) rather than a real anchor choice — music gets there
 * via a plain `atrim=duration=D` because it is backed by a
 * `-stream_loop -1`'d file, and dialogue because `alignSourceAudioClock`
 * lays a source track that starts late or ends early on the clip window
 * before any cut, scene or mix stage reads it (a source that already covers
 * the window needs no help); one-shot SFX branches are NOT backed by
 * anything that long on their own (a short SFX file plus `adelay` can end
 * far short of D), so `buildSfxAudioFilter` pads with `apad` BEFORE its own
 * `atrim=duration=D` to actually guarantee this invariant instead of just
 * assuming it (see that function's doc comment for the truncation bug this
 * fixes).
 *
 * Byte-identical to the pre-SFX/pre-ducking dialogue+music filter whenever
 * `sfx` is empty and `music.duckingWindows` is unset — both new suffixes
 * collapse to `""` in that case, and a single dialogue+music branch pair
 * takes the same 2-input `amix` path as before.
 *
 * SFX placements whose `startSec` has drifted at/past `clipDurationSec`
 * (shouldn't happen — callers are expected to filter these out earlier so
 * the download/input never happens — kept here too as a defensive second
 * gate) are silently dropped rather than mixed in as an always-silent
 * branch.
 */
function buildAudioMixFilter(params: {
	audio: BoundCompositionAudioRenderRequest;
	resolvedSceneAssets?: Readonly<
		Record<string, ResolvedSceneAsset>
	>;
	clipDurationSec: number;
	/** Label to read the dialogue/source audio from — defaults to `[0:a]`
	 *  (the raw source input). Cut-concat renders pass `[acat]` instead so the
	 *  dialogue mix reads the concatenated edited-timeline audio, same as
	 *  every other downstream audio consumer (vizard-parity Phase B step 7). */
	dialogueInputRef?: string;
	/** One input per Music Block, in `audio.music` order. */
	musicInputIndexes: readonly number[];
	sfxInputIndexes: readonly number[];
	/** Limiter ceiling of a corrective re-encode (linear); every other mix
	 *  keeps its exact graph. */
	peakCeiling?: number;
}): string {
	const duration = Math.max(0.1, params.clipDurationSec);
	const fadeChain = buildAudioFadeChain(params.audio.outputFades);
	const dialogueInputRef = params.dialogueInputRef ?? "[0:a]";
	const sfxEntries = params.audio.soundEffects
		.map((plan, index) => ({
			plan,
			inputIndex: params.sfxInputIndexes[index]!,
		}))
		.filter((entry) => entry.plan.activeRange.startSec < duration);
	const beepEntries = params.audio.censors.filter(
		(censor): censor is Extract<typeof censor, { treatment: "beep" }> =>
			censor.treatment === "beep",
	);

	const branchFilters: string[] = [];
	const branchLabels: string[] = [];

	if (params.audio.source.available) {
		// normalize=0 below: amix's default normalization divides every input by
		// the input count (i.e. -6dB per input for a 2-input mix), quietly
		// ducking the dialogue whenever music/SFX is added. Each branch's own
		// level is already under explicit control (music `volume=`, SFX
		// `volume=`, dialogue gain), so every branch must mix at unity gain —
		// applied here on the dialogue branch (before amix) same as the
		// no-music path.
		const dialogueGainFilter = buildSourceGainFilter(params.audio);
		const label = "[maina]";
		branchFilters.push(
			dialogueGainFilter
				? `${dialogueInputRef}atrim=duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS,${dialogueGainFilter}${label}`
				: `${dialogueInputRef}atrim=duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS${label}`,
		);
		branchLabels.push(label);
	}

	beepEntries.forEach((censor, index) => {
		const label = `[censor${index}a]`;
		branchFilters.push(
			buildCensorBeepAudioFilter({
				censor,
				clipDurationSec: duration,
				label,
			}),
		);
		branchLabels.push(label);
	});

	params.audio.music.forEach((plan, index) => {
		const inputIndex = params.musicInputIndexes[index];
		if (inputIndex === undefined || plan.activeRange.startSec >= duration) {
			return;
		}
		const label = `[music${index}a]`;
		branchFilters.push(
			buildMusicAudioFilter({
				musicInputIndex: inputIndex,
				music: plan,
				clipDurationSec: duration,
				label,
			}),
		);
		branchLabels.push(label);
	});

	sfxEntries.forEach(({ inputIndex, plan }, index) => {
		const label = `[sfx${index}a]`;
		branchFilters.push(
			buildSfxAudioFilter({
				sfxInputIndex: inputIndex,
				sfx: plan,
				clipDurationSec: duration,
				label,
			}),
		);
		branchLabels.push(label);
	});

	if (branchLabels.length === 0) {
		// No dialogue, no music, no SFX. Callers only reach this function when
		// at least music or SFX is present (see the `hasMixedAudio` gate at
		// each call site), so this only fires when every SFX placement got
		// dropped by the defensive duration filter above AND there's no source
		// audio and no music — degrade to silence rather than emit an amix with
		// zero inputs.
		return `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration=${duration.toFixed(3)}[outa]`;
	}

	const peakLimiter =
		params.peakCeiling === undefined
			? null
			: mixPeakLimiterFilter(params.peakCeiling);

	if (branchLabels.length === 1) {
		const limiter =
			beepEntries.length > 0 ? "alimiter=limit=0.950:level=disabled," : "";
		return `${branchFilters[0]};${branchLabels[0]}${limiter}${peakLimiter ? `${peakLimiter},` : ""}${fadeChain}[outa]`;
	}

	const limiter =
		(beepEntries.length > 0 ? ",alimiter=limit=0.950:level=disabled" : "") +
		(peakLimiter ? `,${peakLimiter}` : "");
	return [
		...branchFilters,
		`${branchLabels.join("")}amix=inputs=${branchLabels.length}:duration=first:dropout_transition=0:normalize=0${limiter},${fadeChain}[outa]`,
	].join(";");
}

function assertBoundAudioMatchesPlan(
	plan: ClipCompositionPlan,
	audio: BoundCompositionAudioRenderRequest | undefined,
): asserts audio is BoundCompositionAudioRenderRequest {
	const planned = compileCompositionPlanAudioSchedule(plan);
	if (!audio || audio.scheduleFingerprint !== planned.scheduleFingerprint) {
		throw new Error("clip_composition_audio_input_mismatch");
	}
}

/** The label every builder reads a dub's dialogue from. */
const DUB_AUDIO_LABEL = "[composition_dub_audio]";
/** Format a dub's dialogue leaves its filter in, whatever its file holds: the
 *  delivery format of every other dialogue-and-music mix, so music mixed with
 *  a 24 kHz mono narration is not narrowed to it. */
export const DUB_OUTPUT_AUDIO = { sampleRate: 48_000, channels: 2 } as const;

/** A dub's narration is on the edited timeline before inserted scenes, so it is
 *  cut to that length (MP3 padding past it never reaches the output) and padded
 *  if the encoder left it short. The result stays the one label the source's
 *  cut-and-concat audio would otherwise provide. */
function dubDialogueFilter(params: {
	plan: ClipCompositionPlan;
	targetId: string;
	inputIndex: number;
}): string {
	const target = params.plan.targets.find(
		(candidate) => candidate.id === params.targetId,
	);
	if (!target) throw new Error("clip_composition_target_missing");
	const inserted = target.scenes.some((scene) =>
		scene.layers.some((layer) => layer.kind === "inserted-scene"),
	);
	const durationSec = inserted
		? target.scenes.reduce(
				(maximum, scene) => Math.max(maximum, scene.sourceRange?.endSec ?? 0),
				0,
			)
		: params.plan.editedDurationSec;
	if (!(durationSec > 0)) throw new Error("invalid_clip_composition_dub_audio");
	return `[${params.inputIndex}:a]aresample=${DUB_OUTPUT_AUDIO.sampleRate},aformat=channel_layouts=stereo,apad,atrim=duration=${durationSec.toFixed(3)},asetpts=PTS-STARTPTS${DUB_AUDIO_LABEL}`;
}

/** A dub's dialogue is not the source's: its gain and mute never apply. */
function dubDialogueAudio(
	audio: BoundCompositionAudioRenderRequest,
): BoundCompositionAudioRenderRequest {
	if (audio.censors.length > 0) {
		// Admission refuses a dub of a clip with censor edits; the translated
		// words have no source words to mask or beep.
		throw new CompositionCommandFailure(
			"dub_censor_unsupported",
			"A dub cannot carry censor edits",
			"permanent",
		);
	}
	return {
		...audio,
		source: { ...audio.source, available: true, gain: 1, muted: false },
	};
}

function buildSingleVideoArgs(params: {
	/** Corrective pass: see `mixPeakLimiterFilter`. */
	mixPeakCeiling?: number;
	encoder: CompositionEncoder;
	sourcePath: string;
	outputPath: string;
	startSec: number;
	endSec: number;
	gridSeekSec: number;
	aspectRatio: ClipAspectRatio;
	probe: SourceProbe;
	subtitlePath: string | null;
	textAssPath?: string | null;
	motionStage?: MotionGraphicStage | null;
 captionFontsDirectory?: string;
	/** libass fonts for the Text Layer script: the vendored faces and the uploads it draws (default: the vendored faces). */
	textFontsDirectory?: string;
	logo?: LogoOverlay | null;
	/** Media Overlay files by `sourceRef`, one input per planned layer slice (`bindMediaOverlayInputs`). */
	mediaOverlayFiles?: Readonly<Record<string, MediaOverlayFile>>;
	/** The animated slices' frame sequences by layer id. */
	mediaOverlaySequences?: Readonly<Record<string, AnimatedFrameSequence>>;
	/** The sole versioned composition policy for every video render. */
	composition: {
		plan: ClipCompositionPlan;
		targetId: string;
	};
	audio: BoundCompositionAudioRenderRequest;
	/** Resolved canvas background (vizard-parity Phase C item 2) — presence
	 *  implies "on" (mode is always "color" or "image"); omit/null preserves
	 *  today's crop-to-fill behavior. See `BackgroundPlan`. */
	background?: BackgroundPlan | null;
	/** Non-empty `deletedRanges` cut plan (vizard-parity Phase B step 7).
	 *  Omitted/uncut: byte-identical to the pre-cut-concat filter graph. */
	cutPlan?: ClipCutPlan | null;
	resolvedSceneAssets?: Readonly<
		Record<string, ResolvedSceneAsset>
	>;
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
}) {
	assertBoundAudioMatchesPlan(params.composition.plan, params.audio);
	if (params.cutPlan?.isEmpty) {
		throw new CompositionCommandFailure(
			"clip_cut_plan_empty",
			"cutPlan has no renderable segments — caller must guard before building ffmpeg args",
			"permanent",
		);
	}
	const isCut = Boolean(params.cutPlan && !params.cutPlan.isUncut);
	const clipDurationSec = params.composition.plan.editedDurationSec;
	// A dub replaces the source's dialogue: no clock alignment, cut-and-concat
	// audio or original-audio output exists beside it.
	const dub = params.audio.dub ?? null;
	const dubAudio = dub ? dubDialogueAudio(params.audio) : null;
	const hasDialogue = Boolean(dub) || params.probe.hasAudio;

	// Input index bookkeeping: source is always 0; background image (fit mode
	// only, when a local downloaded path is available), logo, music, then each
	// SFX placement each consume the next slot IF present — same order the
	// args are pushed in below. Byte-identical to before this feature when
	// `background`/`sfx` are absent/off (bgImageInputIndex stays null,
	// logoInputIndex/musicInputIndex fall back to the same 1/2 values the old
	// hardcoded literals used, sfxInputIndexes stays an empty array).
	const usesBackgroundImage = Boolean(
		params.background?.mode === "image" && params.background.imagePath,
	);
	const plannedTarget = params.composition.plan.targets.find(
		(target) => target.id === params.composition.targetId,
	);
	if (!plannedTarget) throw new Error("clip_composition_target_missing");
	const plannedLogo = plannedTarget.visualLayers.find(
		(layer) => layer.kind === "logo",
	);
	if (Boolean(plannedLogo) !== Boolean(params.logo)) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}
	let nextInputIndex = 1;
	const bgImageInputIndex = usesBackgroundImage ? nextInputIndex++ : null;
	const sceneAssetRefs = [
		...new Set(
			plannedTarget.scenes.flatMap((scene) =>
				scene.layers.flatMap((layer) =>
					layer.kind === "inserted-scene" && layer.sourceRef
						? [layer.sourceRef]
						: [],
				),
			),
		),
	];
	const hasInsertedScenes = plannedTarget.scenes.some((scene) =>
		scene.layers.some((layer) => layer.kind === "inserted-scene"),
	);
	const sceneInputStartIndex =
		sceneAssetRefs.length > 0 ? nextInputIndex : null;
	nextInputIndex += sceneAssetRefs.length;
	const logoInputIndex = plannedLogo ? nextInputIndex++ : null;
	const mediaOverlays = bindMediaOverlayInputs({
		layers: plannedTarget.visualLayers.filter((layer) => layer.kind === "media-overlay"),
		files: params.mediaOverlayFiles,
		sequences: params.mediaOverlaySequences,
		firstInputIndex: nextInputIndex,
	});
	nextInputIndex += mediaOverlays.length;
	const musicInputIndexes = params.audio.music.map(() => nextInputIndex++);
	const sfxInputIndexes = params.audio.soundEffects.map(() => nextInputIndex++);
	const dubInputIndex = dub ? nextInputIndex++ : null;
	// A source on the frame grid reads its video from a last input.
	const gridInput = sourceFrameGridInput(params.probe, nextInputIndex);

	const alignedAudio = dub ? null : alignSourceAudioClock(params);
	const alignedVideo = alignSourceVideoTail({ ...params, videoInput: gridInput?.label ?? "[0:v]" });
	// The frame grid comes before any cut: a cut keeps whole grid frames.
	const gridVideo = constantRateSourceStage(
		params.probe,
		alignedVideo?.label ?? gridInput?.label ?? "[0:v]",
		params.startSec,
	);
	const cutConcat = isCut
		? buildCutConcatFilter({
				cutPlan: params.cutPlan!,
				clipStartSec: params.startSec,
				includeAudio: !dub && params.probe.hasAudio,
				videoInputRef: gridVideo.label,
				...(alignedAudio ? { audioInputRef: alignedAudio.label } : {}),
			})
		: null;
	const sourceVideo = displaySourceStage(
		params.probe,
		params.composition.plan,
		cutConcat ? cutConcat.videoLabel! : gridVideo.label,
	);
	const videoInputLabel = sourceVideo.label;
	const audioInputLabel = dub
		? DUB_AUDIO_LABEL
		: cutConcat
			? cutConcat.audioLabel
			: params.probe.hasAudio
				? (alignedAudio?.label ?? "[0:a:0]")
				: null;

	const filterParts: string[] = [
		...(dubInputIndex === null
			? []
			: [
					dubDialogueFilter({
						plan: params.composition.plan,
						targetId: params.composition.targetId,
						inputIndex: dubInputIndex,
					}),
				]),
		...(alignedAudio?.filterParts ?? []),
		...(alignedVideo?.filterParts ?? []),
		...gridVideo.filterParts,
		...(cutConcat ? cutConcat.filterParts : []),
		...sourceVideo.filterParts,
	];

	const compiled = compileCompositionPlanVideo({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		videoInputLabel,
		videoClockIsEdited: isCut,
		outputLabel: "[composition_base]",
		...(isCut ? { trailingChain: cutFrameGridChain(renderOutputFrameRate(params.probe), clipDurationSec) } : {}),
		backgroundImageInputIndex: bgImageInputIndex,
		fps: generatedFrameRateOf(params.probe),
		hdrAssets: params.hdrAssets,
		resolvedSceneAssets: params.resolvedSceneAssets,
		resolvedSceneFonts: params.resolvedSceneFonts,
		sceneInputStartIndex: sceneInputStartIndex ?? undefined,
	});
	filterParts.push(...compiled.filterParts);
	const sceneAudio = compileCompositionPlanSceneAudio({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		sourceAudioLabel: audioInputLabel,
		sceneInputs: sceneAssetRefs.map((sourceRef, index) => ({
			sourceRef,
			inputIndex: sceneInputStartIndex! + index,
			hasAudio: params.resolvedSceneAssets?.[sourceRef]?.hasAudio ?? false,
		})),
		unityGain: Boolean(dub),
	});
	filterParts.push(...sceneAudio.filterParts);
	const sceneDialogueLabel = hasInsertedScenes ? sceneAudio.outputLabel : null;
	const visual = compileCompositionPlanVisualLayers({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		inputLabel: "[composition_base]",
		outputLabel: "[outv]",
		subtitlePath: params.subtitlePath,
		textAssPath: params.textAssPath,
		motionStage: params.motionStage ?? null,
 captionFontsDirectory: params.captionFontsDirectory,
		...(params.textFontsDirectory ? { textFontsDirectory: params.textFontsDirectory } : {}),
		logoInputIndex,
		mediaOverlayInputs: mediaOverlays,
		hdrAssets: params.hdrAssets,
		fps: renderOutputFrameRate(params.probe),
	});
	filterParts.push(...visual.filterParts);
	if (
		visual.logoInput &&
		(!params.logo || visual.logoInput.sourceRef !== params.logo.ref)
	) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}
	assertMediaOverlayInputsBound(mediaOverlays, visual.mediaOverlayInputs);
	const sdrTag = sdrTagStage(params.probe, params.hdrAssets, "[outv]");
	filterParts.push(...sdrTag.filterParts);
	const finalLabel = sdrTag.label;

	const args = [
		"-y",
		...httpSourceInputArgs(params.sourcePath),
		"-ss",
		String(params.startSec),
		"-t",
		String(params.endSec - params.startSec),
		"-i",
		params.sourcePath,
	];

	if (bgImageInputIndex != null) {
		args.push("-i", params.background!.imagePath!);
	}

	for (const sourceRef of sceneAssetRefs) {
		const asset = params.resolvedSceneAssets?.[sourceRef];
		if (!asset) throw new Error("clip_composition_scene_input_missing");
		args.push(...sceneInputArgs(asset));
	}

	if (plannedLogo && params.logo) {
		args.push("-i", params.logo.filePath);
	}

	for (const overlay of mediaOverlays) args.push(...overlay.args);

	for (const music of params.audio.music) {
		args.push("-stream_loop", "-1", "-i", music.path);
	}

	for (const sfx of params.audio.soundEffects) {
		// No -stream_loop: SFX is one-shot, never looped, unlike music above.
		args.push("-i", sfx.path);
	}

	if (dub) args.push("-i", dub.path);
	if (gridInput) args.push(...gridInput.args(params));

	const audioForRender = dubAudio
		? dubAudio
		: sceneDialogueLabel
			? { ...params.audio, source: { ...params.audio.source, available: true, gain: 1, muted: false } }
			: params.audio;
	const hasMixedAudio =
		musicInputIndexes.length > 0 ||
		sfxInputIndexes.length > 0 ||
		params.audio.censors.some((censor) => censor.treatment === "beep");
	if (hasMixedAudio) {
		filterParts.push(
			buildAudioMixFilter({
				peakCeiling: params.mixPeakCeiling,
				audio: audioForRender,
				clipDurationSec,
				dialogueInputRef:
					sceneDialogueLabel ??
					(dub
						? DUB_AUDIO_LABEL
						: cutConcat
							? cutConcat.audioLabel!
							: alignedAudio?.label),
				musicInputIndexes,
				sfxInputIndexes,
			}),
		);
	} else if (sceneDialogueLabel || audioInputLabel) {
		filterParts.push(
			`${sceneDialogueLabel ?? audioInputLabel}${buildDialogueAudioFilter(audioForRender)}[outa]`,
		);
	}

	args.push(
		"-filter_complex",
		filterParts.join(";"),
		"-map",
		finalLabel,
		...x264VideoArgs(params.encoder, renderOutputFrameRate(params.probe)),
	);

	if (hasMixedAudio) {
		args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "128k", "-shortest");
	} else if (sceneDialogueLabel || hasDialogue) {
		args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "128k");
	} else {
		args.push("-an");
	}

	// Explicit output-duration bound: whatever the filter graph does upstream
	// (an over-long B-roll/music input, a framesync quirk, etc.), the encoded
	// output can never exceed the clip's own planned duration.
	args.push(
		"-t",
		clipDurationSec.toFixed(3),
		"-movflags",
		"+faststart",
		"-max_muxing_queue_size",
		"1024",
		params.outputPath,
	);

	return args;
}

/**
 * Builds FFmpeg args from a composition plan containing B-roll layers. Asset
 * paths are keyed by the plan's sourceRef; the adapter validates and compiles
 * every planned interval so callers cannot supply a parallel timing model.
 */
function buildBrollVideoArgs(params: {
	/** Corrective pass: see `mixPeakLimiterFilter`. */
	mixPeakCeiling?: number;
	encoder: CompositionEncoder;
	sourcePath: string;
	resolvedBrollAssets: Readonly<Record<string, string>>;
	outputPath: string;
	startSec: number;
	endSec: number;
	gridSeekSec: number;
	aspectRatio: ClipAspectRatio;
	probe: SourceProbe;
	subtitlePath: string | null;
	textAssPath?: string | null;
	motionStage?: MotionGraphicStage | null;
 captionFontsDirectory?: string;
	/** libass fonts for the Text Layer script: the vendored faces and the uploads it draws (default: the vendored faces). */
	textFontsDirectory?: string;
	logo?: LogoOverlay | null;
	/** Media Overlay files by `sourceRef`, one input per planned layer slice (`bindMediaOverlayInputs`). */
	mediaOverlayFiles?: Readonly<Record<string, MediaOverlayFile>>;
	/** The animated slices' frame sequences by layer id. */
	mediaOverlaySequences?: Readonly<Record<string, AnimatedFrameSequence>>;
	composition: {
		plan: ClipCompositionPlan;
		targetId: string;
	};
	audio: BoundCompositionAudioRenderRequest;
	/** Resolved canvas background (vizard-parity Phase C item 2) — see
	 *  `buildSingleVideoArgs`'s param doc; same contract here. */
	background?: BackgroundPlan | null;
	/** See `buildSingleVideoArgs` — same cut-concat contract. */
	cutPlan?: ClipCutPlan | null;
	resolvedSceneAssets?: Readonly<
		Record<string, ResolvedSceneAsset>
	>;
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
}) {
	assertBoundAudioMatchesPlan(params.composition.plan, params.audio);
	if (Object.keys(params.resolvedBrollAssets).length === 0) {
		throw new CompositionCommandFailure(
			"broll_cutaways_empty",
			"buildBrollVideoArgs requires at least one cutaway",
			"permanent",
		);
	}
	if (params.cutPlan?.isEmpty) {
		throw new CompositionCommandFailure(
			"clip_cut_plan_empty",
			"cutPlan has no renderable segments — caller must guard before building ffmpeg args",
			"permanent",
		);
	}

	const config = aspectRatioConfig.get(params.aspectRatio);
	if (!config) {
		throw new CompositionCommandFailure(
			"unsupported_aspect_ratio",
			`Unsupported aspect ratio: ${params.aspectRatio}`,
			"permanent",
		);
	}
	// Input index bookkeeping: source(0), background image (fit mode only,
	// when a local downloaded path is available), then the cutaways, then
	// logo, then music — same order the args are pushed in below. `bgOffset`
	// is 0 when background is absent/off, so every index below is
	// byte-identical to before this feature in that case.
	const usesBackgroundImage = Boolean(
		params.background?.mode === "image" && params.background.imagePath,
	);
	const bgImageInputIndex = usesBackgroundImage ? 1 : null;
	const bgOffset = usesBackgroundImage ? 1 : 0;
	const plannedTargetForScenes = params.composition.plan.targets.find(
		(target) => target.id === params.composition.targetId,
	);
	if (!plannedTargetForScenes)
		throw new Error("clip_composition_target_missing");
	const sceneAssetRefs = [
		...new Set(
			plannedTargetForScenes.scenes.flatMap((scene) =>
				scene.layers.flatMap((layer) =>
					layer.kind === "inserted-scene" && layer.sourceRef
						? [layer.sourceRef]
						: [],
				),
			),
		),
	];
	const hasInsertedScenes = plannedTargetForScenes.scenes.some((scene) =>
		scene.layers.some((layer) => layer.kind === "inserted-scene"),
	);
	const isCut = Boolean(params.cutPlan && !params.cutPlan.isUncut);
	const clipDurationSec = params.composition.plan.editedDurationSec;
	// See `buildSingleVideoArgs`: a dub replaces the source's dialogue.
	const dub = params.audio.dub ?? null;
	const dubAudio = dub ? dubDialogueAudio(params.audio) : null;
	const hasDialogue = Boolean(dub) || params.probe.hasAudio;

	// One input per planned placement, so a reused asset takes two slots and
	// resolved assets outside the plan take none.
	const cutawayCount = plannedCompositionBrollPlacements(
		params.composition.plan,
		params.composition.targetId,
	).length;
	// The source's frame-grid video, when it needs one, is the last input.
	const gridInput = sourceFrameGridInput(
		params.probe,
		1 +
			bgOffset +
			cutawayCount +
			sceneAssetRefs.length +
			(plannedTargetForScenes.visualLayers.some((layer) => layer.kind === "logo") ? 1 : 0) +
			plannedTargetForScenes.visualLayers.filter((layer) => layer.kind === "media-overlay").length +
			params.audio.music.length +
			params.audio.soundEffects.length +
			(dub ? 1 : 0),
	);

	const alignedAudio = dub ? null : alignSourceAudioClock(params);
	const alignedVideo = alignSourceVideoTail({ ...params, videoInput: gridInput?.label ?? "[0:v]" });
	// The frame grid comes before any cut: a cut keeps whole grid frames.
	const gridVideo = constantRateSourceStage(
		params.probe,
		alignedVideo?.label ?? gridInput?.label ?? "[0:v]",
		params.startSec,
	);
	const cutConcat = isCut
		? buildCutConcatFilter({
				cutPlan: params.cutPlan!,
				clipStartSec: params.startSec,
				includeAudio: !dub && params.probe.hasAudio,
				videoInputRef: gridVideo.label,
				...(alignedAudio ? { audioInputRef: alignedAudio.label } : {}),
			})
		: null;
	const sourceVideo = displaySourceStage(
		params.probe,
		params.composition.plan,
		cutConcat ? cutConcat.videoLabel! : gridVideo.label,
	);
	const videoInputLabel = sourceVideo.label;
	const audioInputLabel = dub
		? DUB_AUDIO_LABEL
		: cutConcat
			? cutConcat.audioLabel
			: params.probe.hasAudio
				? (alignedAudio?.label ?? "[0:a:0]")
				: null;

	const parts: string[] = [
		...(alignedAudio?.filterParts ?? []),
		...(alignedVideo?.filterParts ?? []),
		...gridVideo.filterParts,
		...(cutConcat ? cutConcat.filterParts : []),
		...sourceVideo.filterParts,
	];
	const compiledComposition = compileCompositionPlanVideo({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		videoInputLabel,
		videoClockIsEdited: isCut,
		outputLabel: "[stage0]",
		...(isCut ? { trailingChain: cutFrameGridChain(renderOutputFrameRate(params.probe), clipDurationSec) } : {}),
		backgroundImageInputIndex: bgImageInputIndex,
		fps: generatedFrameRateOf(params.probe),
		hdrAssets: params.hdrAssets,
		resolvedBrollAssets: params.resolvedBrollAssets,
		brollInputStartIndex: 1 + bgOffset,
		resolvedSceneAssets: params.resolvedSceneAssets,
		resolvedSceneFonts: params.resolvedSceneFonts,
		sceneInputStartIndex:
			sceneAssetRefs.length > 0 ? 1 + bgOffset + cutawayCount : undefined,
	});
	const plannedTarget = params.composition.plan.targets.find(
		(target) => target.id === params.composition.targetId,
	);
	if (!plannedTarget) throw new Error("clip_composition_target_missing");
	const plannedLogo = plannedTarget.visualLayers.find(
		(layer) => layer.kind === "logo",
	);
	if (Boolean(plannedLogo) !== Boolean(params.logo)) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}
	const logoInputIndex = plannedLogo
		? 1 + bgOffset + cutawayCount + sceneAssetRefs.length
		: null;
	const mediaOverlays = bindMediaOverlayInputs({
		layers: plannedTarget.visualLayers.filter((layer) => layer.kind === "media-overlay"),
		files: params.mediaOverlayFiles,
		sequences: params.mediaOverlaySequences,
		firstInputIndex: 1 + bgOffset + cutawayCount + sceneAssetRefs.length + (plannedLogo ? 1 : 0),
	});
	parts.push(...compiledComposition.filterParts);
	const sceneAudio = compileCompositionPlanSceneAudio({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		sourceAudioLabel: audioInputLabel,
		sceneInputs: sceneAssetRefs.map((sourceRef, index) => ({
			sourceRef,
			inputIndex: 1 + bgOffset + cutawayCount + index,
			hasAudio: params.resolvedSceneAssets?.[sourceRef]?.hasAudio ?? false,
		})),
		unityGain: Boolean(dub),
	});
	parts.push(...sceneAudio.filterParts);
	const sceneDialogueLabel = hasInsertedScenes ? sceneAudio.outputLabel : null;
	const visual = compileCompositionPlanVisualLayers({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		inputLabel: "[stage0]",
		outputLabel: "[outv]",
		subtitlePath: params.subtitlePath,
		textAssPath: params.textAssPath,
		motionStage: params.motionStage ?? null,
 captionFontsDirectory: params.captionFontsDirectory,
		...(params.textFontsDirectory ? { textFontsDirectory: params.textFontsDirectory } : {}),
		logoInputIndex,
		mediaOverlayInputs: mediaOverlays,
		hdrAssets: params.hdrAssets,
		fps: renderOutputFrameRate(params.probe),
	});
	parts.push(...visual.filterParts);
	if (
		visual.logoInput &&
		(!params.logo || visual.logoInput.sourceRef !== params.logo.ref)
	) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}
	assertMediaOverlayInputsBound(mediaOverlays, visual.mediaOverlayInputs);
	const sdrTag = sdrTagStage(params.probe, params.hdrAssets, "[outv]");
	parts.push(...sdrTag.filterParts);
	const finalLabel = sdrTag.label;

	const args = [
		"-y",
		...httpSourceInputArgs(params.sourcePath),
		"-ss",
		String(params.startSec),
		"-t",
		String(params.endSec - params.startSec),
		"-i",
		params.sourcePath,
	];

	if (bgImageInputIndex != null) {
		args.push("-i", params.background!.imagePath!);
	}

	for (const cutaway of compiledComposition.brollInputs) {
		// Each B-roll input gets its own `-t`, scoped to just this input (ffmpeg
		// resets per-input options at each `-i`), sized to exactly its own
		// cutaway window. Without this, `overlay` runs until the *longer* of its
		// two inputs finishes (shortest defaults to 0), so any B-roll asset
		// longer than its window silently stretched the whole rendered output
		// past its own planned end (frozen final frame, silent audio) — trimming
		// here means each B-roll stream can never outlast its own window.
		const windowDurationSec = Math.max(0.1, cutaway.endSec - cutaway.startSec);
		if (cutaway.kind === "image") args.push("-loop", "1");
		args.push("-t", windowDurationSec.toFixed(3), "-i", cutaway.path);
	}

	for (const sourceRef of sceneAssetRefs) {
		const asset = params.resolvedSceneAssets?.[sourceRef];
		if (!asset) throw new Error("clip_composition_scene_input_missing");
		args.push(...sceneInputArgs(asset));
	}

	if (plannedLogo && params.logo) args.push("-i", params.logo.filePath);

	for (const overlay of mediaOverlays) args.push(...overlay.args);

	// Music, then SFX, each consume the next input slot — same order as
	// buildSingleVideoArgs. musicInputIndex is the first music slot, computed
	// unconditionally (even when music is absent) so the later indexes can be
	// derived from it without duplicating the bgOffset/cutawayCount/logo
	// arithmetic.
	const musicInputIndex =
		1 + bgOffset + cutawayCount + sceneAssetRefs.length + (plannedLogo ? 1 : 0) + mediaOverlays.length;
	const musicInputIndexes = params.audio.music.map((_, i) => musicInputIndex + i);
	const sfxInputIndexes = params.audio.soundEffects.map(
		(_, i) => musicInputIndex + params.audio.music.length + i,
	);

	for (const music of params.audio.music) {
		args.push("-stream_loop", "-1", "-i", music.path);
	}
	for (const sfx of params.audio.soundEffects) {
		args.push("-i", sfx.path);
	}
	if (dub) {
		args.push("-i", dub.path);
		// The dub's filter reads the last input; it leads the graph like the
		// source's own clock alignment does.
		parts.unshift(
			dubDialogueFilter({
				plan: params.composition.plan,
				targetId: params.composition.targetId,
				inputIndex:
					musicInputIndex +
					params.audio.music.length +
					params.audio.soundEffects.length,
			}),
		);
	}
	if (gridInput) args.push(...gridInput.args(params));

	const audioForRender = dubAudio
		? dubAudio
		: sceneDialogueLabel
			? { ...params.audio, source: { ...params.audio.source, available: true, gain: 1, muted: false } }
			: params.audio;
	const hasMixedAudio =
		musicInputIndexes.length > 0 ||
		sfxInputIndexes.length > 0 ||
		params.audio.censors.some((censor) => censor.treatment === "beep");
	if (hasMixedAudio) {
		parts.push(
			buildAudioMixFilter({
				peakCeiling: params.mixPeakCeiling,
				audio: audioForRender,
				clipDurationSec,
				dialogueInputRef:
					sceneDialogueLabel ??
					(dub
						? DUB_AUDIO_LABEL
						: cutConcat
							? cutConcat.audioLabel!
							: alignedAudio?.label),
				musicInputIndexes,
				sfxInputIndexes,
			}),
		);
	} else if (sceneDialogueLabel || audioInputLabel) {
		parts.push(
			`${sceneDialogueLabel ?? audioInputLabel}${buildDialogueAudioFilter(audioForRender)}[outa]`,
		);
	}

	args.push("-filter_complex", parts.join(";"), "-map", finalLabel);

	if (hasMixedAudio) {
		args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "128k", "-shortest");
	} else if (sceneDialogueLabel || hasDialogue) {
		args.push("-map", "[outa]", "-c:a", "aac", "-b:a", "128k");
	} else {
		args.push("-an");
	}

	// Belt-and-suspenders output-duration bound (see buildSingleVideoArgs):
	// even with every B-roll input now trimmed, this guarantees the encoded
	// output can never exceed the clip's own planned duration.
	args.push(
		...x264VideoArgs(params.encoder, renderOutputFrameRate(params.probe)),
		"-t",
		clipDurationSec.toFixed(3),
		"-movflags",
		"+faststart",
		"-max_muxing_queue_size",
		"1024",
		params.outputPath,
	);

	return args;
}

function buildAudiogramArgs(params: {
	/** Corrective pass: see `mixPeakLimiterFilter`. */
	mixPeakCeiling?: number;
	encoder: CompositionEncoder;
	sourcePath: string;
	outputPath: string;
	startSec: number;
	endSec: number;
	aspectRatio: ClipAspectRatio;
	probe: WorkerMediaInspection;
	composition: {
		plan: ClipCompositionPlan;
		targetId: string;
	};
	clipDurationSec: number;
	subtitlePath: string | null;
	textAssPath?: string | null;
	motionStage?: MotionGraphicStage | null;
 captionFontsDirectory?: string;
	/** libass fonts for the Text Layer script: the vendored faces and the uploads it draws (default: the vendored faces). */
	textFontsDirectory?: string;
	logo?: LogoOverlay | null;
	/** Media Overlay files by `sourceRef`, one input per planned layer slice (`bindMediaOverlayInputs`). */
	mediaOverlayFiles?: Readonly<Record<string, MediaOverlayFile>>;
	/** The animated slices' frame sequences by layer id. */
	mediaOverlaySequences?: Readonly<Record<string, AnimatedFrameSequence>>;
	audio: BoundCompositionAudioRenderRequest;
	resolvedSceneAssets?: Readonly<
		Record<string, ResolvedSceneAsset>
	>;
	/** HDR Media Overlay videos, tone-mapped to SDR like the other builders. */
	hdrAssets?: Readonly<Record<string, HdrColor>>;
	resolvedSceneFonts?: Readonly<Record<string, string>>;
	/** See `buildSingleVideoArgs` — same cut-concat contract, applied to the
	 *  audio stream only (audiogram sources have no video track). Callers must
	 *  pass `clipDurationSec` already set to the plan's edited duration when
	 *  cut — this builder does not derive it itself. */
	cutPlan?: ClipCutPlan | null;
}) {
	assertBoundAudioMatchesPlan(params.composition.plan, params.audio);
	const config = aspectRatioConfig.get(params.aspectRatio);

	if (!config) {
		throw new CompositionCommandFailure(
			"unsupported_aspect_ratio",
			`Unsupported aspect ratio: ${params.aspectRatio}`,
			"permanent",
		);
	}
	if (params.cutPlan?.isEmpty) {
		throw new CompositionCommandFailure(
			"clip_cut_plan_empty",
			"cutPlan has no renderable segments — caller must guard before building ffmpeg args",
			"permanent",
		);
	}

	const audiogram = compileCompositionPlanAudiogram(
		params.composition.plan,
		params.composition.targetId,
	);
	const { width: W, height: H } = audiogram.canvas;
	const plannedTarget = params.composition.plan.targets.find(
		(target) => target.id === params.composition.targetId,
	);
	if (!plannedTarget) throw new Error("clip_composition_target_missing");
	const insertedLayers = plannedTarget.scenes.flatMap((scene) =>
		scene.layers.filter((layer) => layer.kind === "inserted-scene"),
	);
	const hasInsertedScenes = insertedLayers.length > 0;
	const sceneAssetRefs = [
		...new Set(
			insertedLayers.flatMap((layer) =>
				layer.sourceRef ? [layer.sourceRef] : [],
			),
		),
	];
	const sourceVisualDurationSec = plannedTarget.scenes.reduce(
		(maximum, scene) => Math.max(maximum, scene.sourceRange?.endSec ?? 0),
		0,
	);
	const outputDurationSec = params.composition.plan.editedDurationSec;
	const planCanvas = plannedTarget.planCanvas ?? audiogram.canvas;
	if (planCanvas.width !== config.width || planCanvas.height !== config.height) {
		throw new CompositionCommandFailure(
			"invalid_clip_composition_target",
			"Audiogram plan canvas does not match the requested aspect ratio",
			"permanent",
		);
	}
	const bgColor = audiogram.backgroundColor.replace("#", "0x");
	const waveColor = hexToFfmpegRgb(audiogram.waveformColor);
	const waveHeight = audiogram.waveformHeight;
	// A dub is already on the edited timeline: the source's cut-and-concat audio
	// does not exist beside it, and the waveform reads the dub.
	const dub = params.audio.dub ?? null;
	const dubAudio = dub ? dubDialogueAudio(params.audio) : null;
	const isCut = Boolean(params.cutPlan && !params.cutPlan.isUncut);
	const cutConcat =
		isCut && !dub
			? buildCutConcatFilter({
					cutPlan: params.cutPlan!,
					clipStartSec: params.startSec,
					includeVideo: false,
					includeAudio: true,
					audioInputRef: "[0:a]",
				})
			: null;
	// Both a cut-and-concat and a dub label are filter outputs, which a second
	// reader needs an explicit split to share (a bare `[0:a]` input is not).
	const audioIsFilterOutput = Boolean(cutConcat) || Boolean(dub);
	const audioInputLabel = dub
		? DUB_AUDIO_LABEL
		: cutConcat
			? cutConcat.audioLabel!
			: "[0:a]";

	// Music and/or SFX (vizard-parity.md "Music/SFX library" — the audiogram
	// path follows whatever it already does for music, so SFX shares the same
	// gate) both mix into the OUTPUT track only, never the waveform — the
	// waveform always visualizes the raw dialogue signal.
	const hasMusicOrSfx =
		params.audio.music.length > 0 ||
		params.audio.soundEffects.length > 0 ||
		params.audio.censors.some((censor) => censor.treatment === "beep");
	const audioForRender = dubAudio
		? dubAudio
		: hasInsertedScenes
			? { ...params.audio, source: { ...params.audio.source, available: true, gain: 1, muted: false } }
			: params.audio;

	const plannedLogo = plannedTarget.visualLayers.find(
		(layer) => layer.kind === "logo",
	);
	if (Boolean(plannedLogo) !== Boolean(params.logo)) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}

	const sceneInputStartIndex = sceneAssetRefs.length > 0 ? 1 : null;
	const logoInputIndex = plannedLogo ? 1 + sceneAssetRefs.length : null;
	const mediaOverlays = bindMediaOverlayInputs({
		layers: plannedTarget.visualLayers.filter((layer) => layer.kind === "media-overlay"),
		files: params.mediaOverlayFiles,
		sequences: params.mediaOverlaySequences,
		firstInputIndex: 1 + sceneAssetRefs.length + (plannedLogo ? 1 : 0),
	});
	const musicInputIndex = 1 + sceneAssetRefs.length + (plannedLogo ? 1 : 0) + mediaOverlays.length;
	const musicInputIndexes = params.audio.music.map(
		(_, index) => musicInputIndex + index,
	);
	const sfxInputIndexes = params.audio.soundEffects.map(
		(_, index) => musicInputIndex + params.audio.music.length + index,
	);
	const dubInputIndex =
		musicInputIndex +
		params.audio.music.length +
		params.audio.soundEffects.length;
	const chain: string[] = [
		...(dub
			? [
					dubDialogueFilter({
						plan: params.composition.plan,
						targetId: params.composition.targetId,
						inputIndex: dubInputIndex,
					}),
				]
			: []),
		...(cutConcat ? cutConcat.filterParts : []),
	];
	let dialogueAudioLabel: string;
	if (hasInsertedScenes) {
		if (sourceVisualDurationSec <= 0)
			throw new Error("invalid_clip_composition_source_scenes");
		chain.push(
			`${audioInputLabel}asplit=2[wavesrc][sceneaudiosrc]`,
			`color=c=${bgColor}:s=${W}x${H}:d=${sourceVisualDurationSec.toFixed(3)}[bg]`,
			`[wavesrc]showwaves=s=${W}x${waveHeight}:mode=cline:colors=${waveColor}:rate=${AUDIOGRAM_FPS}[wave]`,
			`[bg][wave]overlay=0:(H-h)/2[audiogram_source]`,
		);
		const sequence = compileCompositionPlanInsertedSceneSequence({
			plan: params.composition.plan,
			targetId: params.composition.targetId,
			baseVideoLabel: "[audiogram_source]",
			outputLabel: "[comp]",
			fps: AUDIOGRAM_FPS,
			resolvedSceneAssets: params.resolvedSceneAssets,
			resolvedSceneFonts: params.resolvedSceneFonts,
			sceneInputStartIndex: sceneInputStartIndex ?? undefined,
		});
		chain.push(...sequence.filterParts);
		const sceneAudio = compileCompositionPlanSceneAudio({
			plan: params.composition.plan,
			targetId: params.composition.targetId,
			sourceAudioLabel: "[sceneaudiosrc]",
			sceneInputs: sceneAssetRefs.map((sourceRef, index) => ({
				sourceRef,
				inputIndex: sceneInputStartIndex! + index,
				hasAudio: params.resolvedSceneAssets?.[sourceRef]?.hasAudio ?? false,
			})),
			unityGain: Boolean(dub),
		});
		chain.push(...sceneAudio.filterParts);
		if (!sceneAudio.outputLabel)
			throw new Error("clip_composition_scene_audio_missing");
		dialogueAudioLabel = sceneAudio.outputLabel;
		if (!hasMusicOrSfx) {
			chain.push(
				`${dialogueAudioLabel}${buildDialogueAudioFilter(audioForRender)}[outa]`,
			);
		}
	} else {
		dialogueAudioLabel = audioIsFilterOutput ? "[dlgsrc]" : audioInputLabel;
		if (hasMusicOrSfx && audioIsFilterOutput) {
			chain.push(`${audioInputLabel}asplit=2[wavesrc][dlgsrc]`);
		}
		const waveSourceLabel =
			hasMusicOrSfx && audioIsFilterOutput ? "[wavesrc]" : audioInputLabel;
		chain.push(
			...(hasMusicOrSfx
				? [
						`color=c=${bgColor}:s=${W}x${H}:d=${outputDurationSec.toFixed(3)}[bg]`,
						`${waveSourceLabel}showwaves=s=${W}x${waveHeight}:mode=cline:colors=${waveColor}:rate=${AUDIOGRAM_FPS}[wave]`,
						`[bg][wave]overlay=0:(H-h)/2[comp]`,
					]
				: [
						`color=c=${bgColor}:s=${W}x${H}:d=${outputDurationSec.toFixed(3)}[bg]`,
						`${audioInputLabel}asplit=2[wavesrc][fadesrc]`,
						`[wavesrc]showwaves=s=${W}x${waveHeight}:mode=cline:colors=${waveColor}:rate=${AUDIOGRAM_FPS}[wave]`,
						`[fadesrc]${buildDialogueAudioFilter(dubAudio ?? params.audio)}[outa]`,
						`[bg][wave]overlay=0:(H-h)/2[comp]`,
					]),
		);
	}

	const visual = compileCompositionPlanVisualLayers({
		plan: params.composition.plan,
		targetId: params.composition.targetId,
		inputLabel: "[comp]",
		outputLabel: "[composition_visual]",
		subtitlePath: params.subtitlePath,
		textAssPath: params.textAssPath,
		motionStage: params.motionStage ?? null,
 captionFontsDirectory: params.captionFontsDirectory,
		...(params.textFontsDirectory ? { textFontsDirectory: params.textFontsDirectory } : {}),
		logoInputIndex,
		mediaOverlayInputs: mediaOverlays,
		hdrAssets: params.hdrAssets,
		fps: { numerator: AUDIOGRAM_FPS, denominator: 1 },
	});
	chain.push(...visual.filterParts);
	if (
		visual.logoInput &&
		(!params.logo || visual.logoInput.sourceRef !== params.logo.ref)
	) {
		throw new Error("clip_composition_logo_asset_mismatch");
	}
	assertMediaOverlayInputsBound(mediaOverlays, visual.mediaOverlayInputs);
	chain.push("[composition_visual]format=yuv420p[outv]");
	const sdrTag = sdrTagStage(params.probe, params.hdrAssets, "[outv]");
	chain.push(...sdrTag.filterParts);
	const videoOutputLabel = sdrTag.label;

	const args = [
		"-y",
		...httpSourceInputArgs(params.sourcePath),
		"-ss",
		String(params.startSec),
		"-t",
		String(params.endSec - params.startSec),
		"-i",
		params.sourcePath,
	];

	for (const sourceRef of sceneAssetRefs) {
		const asset = params.resolvedSceneAssets?.[sourceRef];
		if (!asset) throw new Error("clip_composition_scene_input_missing");
		args.push(...sceneInputArgs(asset));
	}
	if (plannedLogo && params.logo) {
		args.push("-i", params.logo.filePath);
	}
	for (const overlay of mediaOverlays) args.push(...overlay.args);
	for (const music of params.audio.music) {
		args.push("-stream_loop", "-1", "-i", music.path);
	}
	for (const sfx of params.audio.soundEffects) {
		args.push("-i", sfx.path);
	}
	if (dub) args.push("-i", dub.path);

	if (hasMusicOrSfx) {
		chain.push(
			buildAudioMixFilter({
				peakCeiling: params.mixPeakCeiling,
				audio: audioForRender,
				clipDurationSec: outputDurationSec,
				dialogueInputRef: dialogueAudioLabel,
				musicInputIndexes,
				sfxInputIndexes,
			}),
		);
	}

	args.push("-filter_complex", chain.join(";"), "-map", videoOutputLabel);

	args.push("-map", "[outa]");

	// -shortest (existing) already bounds this to the shorter of video/audio;
	// -t is a belt-and-suspenders explicit bound (see buildSingleVideoArgs).
	args.push(
		"-shortest",
		"-t",
		outputDurationSec.toFixed(3),
		...x264VideoArgs(params.encoder),
		"-c:a",
		"aac",
		"-b:a",
		"128k",
		"-movflags",
		"+faststart",
		"-max_muxing_queue_size",
		"1024",
		params.outputPath,
	);

	return args;
}

/**
 * The 2/3 downscale fragment for a "720p" export (1080p-class output ->
 * 720p-class), keyed off the row's `resolution` (vizard-parity Phase C
 * export options) rather than a hardcoded free-tier assumption. "1080p"
 * renders at the base resolution for the aspect ratio — no scale filter.
 */
