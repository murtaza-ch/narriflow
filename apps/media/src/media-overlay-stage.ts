import type { CompositionMediaOverlayVisualLayer, MediaOverlayGeometry } from "@narriflow/composition-plan";
import { orientationFilters } from "./motion-graphic-images";

/**
 * The FFmpeg input and filter chain of one Media Overlay layer slice (plan D4, "Export (FFmpeg)").
 * Every number comes from the plan layer's geometry; nothing here recomputes it. Pure functions:
 * the command builders thread the inputs exactly as they thread the logo's.
 */

/** A downloaded overlay file. `orientation` is the EXIF orientation (1 to 8) of a still, read when inputs are prepared. */
export interface MediaOverlayFile {
	readonly path: string;
	readonly orientation?: number;
}

/** One layer slice bound to the FFmpeg input that reads its file. */
export interface BoundMediaOverlayInput {
	readonly layer: CompositionMediaOverlayVisualLayer;
	readonly inputIndex: number;
	readonly file: MediaOverlayFile;
	/** The `-i` arguments, in the order the builder pushes them. */
	readonly args: readonly string[];
}

/** Plain decimals, never exponent notation. */
function decimal(value: number, places = 6): string {
	return Number(value.toFixed(places)).toString();
}

/** The rotation as filters: nothing at 0 degrees, `transpose` or flips for the right angles, `rotate` otherwise. Clockwise positive. */
export function mediaOverlayRotationFilters(geometry: MediaOverlayGeometry): string[] {
	const degrees = geometry.rotationDeg;
	if (degrees === 0) return [];
	if (degrees === 90) return ["transpose=1"];
	if (degrees === -90) return ["transpose=2"];
	if (Math.abs(degrees) === 180) return ["hflip", "vflip"];
	return [`rotate=a=${decimal((degrees * Math.PI) / 180, 8)}:ow=${geometry.box.width}:oh=${geometry.box.height}:c=black@0:bilinear=1`];
}

function unsupportedKind(): never {
	// Ticket 29 draws animated images.
	throw new Error("clip_composition_media_overlay_kind_unsupported");
}

/** The input options and file for one slice: a still reads its one frame, a video its own window with no audio. */
export function mediaOverlayInputArgs(layer: CompositionMediaOverlayVisualLayer, file: MediaOverlayFile): string[] {
	if (layer.mediaKind === "image") return ["-noautorotate", "-i", file.path];
	if (layer.mediaKind === "video") {
		const lengthSec = layer.activeRange.endSec - layer.activeRange.startSec;
		return ["-ss", decimal(layer.sourceStartSec), "-t", decimal(lengthSec), "-an", "-i", file.path];
	}
	return unsupportedKind();
}

/** The filters that turn the input into the picture drawn at `geometry.box`. `hdrChain` is the video's HDR-to-SDR step, when it is HDR. */
export function mediaOverlayChain(layer: CompositionMediaOverlayVisualLayer, options: { orientation?: number; hdrChain?: string | null }): string[] {
	const { geometry } = layer;
	const { source, crop, size } = geometry;
	const fullCrop = crop.x === 0 && crop.y === 0 && crop.width === source.width && crop.height === source.height;
	const cropped = fullCrop ? [] : [`crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`];
	const fit = `scale=${size.width}:${size.height}:flags=lanczos`;
	if (layer.mediaKind === "image") {
		return [...orientationFilters(options.orientation ?? 1), "format=rgba", ...cropped, fit, ...mediaOverlayRotationFilters(geometry)];
	}
	if (layer.mediaKind === "video") {
		return [
			...(options.hdrChain ? [options.hdrChain] : []),
			// FFmpeg has already turned the picture upright; this makes it the plan's square-pixel raster.
			`scale=${source.width}:${source.height}:flags=lanczos`,
			"setsar=1",
			"format=rgba",
			...cropped,
			fit,
			...mediaOverlayRotationFilters(geometry),
			`setpts=PTS-STARTPTS+${decimal(layer.activeRange.startSec)}/TB`,
		];
	}
	return unsupportedKind();
}

/** The graph parts drawing one slice over `source` into `output`; `label` names the prepared picture. */
export function mediaOverlayFilterParts(input: {
	layer: CompositionMediaOverlayVisualLayer;
	inputIndex: number;
	orientation?: number;
	hdrChain?: string | null;
	source: string;
	output: string;
	label: string;
}): string[] {
	const { layer } = input;
	const { box } = layer.geometry;
	const range = `gte(t,${decimal(layer.activeRange.startSec)})*lt(t,${decimal(layer.activeRange.endSec)})`;
	// A still's one frame is held (the default); a video that ends hands the frame back to the picture below.
	const end = layer.mediaKind === "video" ? ":eof_action=pass" : "";
	return [
		`[${input.inputIndex}:v]${mediaOverlayChain(layer, input).join(",")}${input.label}`,
		`${input.source}${input.label}overlay=${box.x}:${box.y}:enable='${range}'${end}${input.output}`,
	];
}

/**
 * One input per layer slice, numbered from `firstInputIndex` in layer order. A layer with no file, or a
 * file that no layer reads, is a defect in the caller, not something to render around.
 */
export function bindMediaOverlayInputs(input: {
	layers: readonly CompositionMediaOverlayVisualLayer[];
	files: Readonly<Record<string, MediaOverlayFile>> | undefined;
	firstInputIndex: number;
}): BoundMediaOverlayInput[] {
	const files = input.files ?? {};
	const planned = new Set(input.layers.map((layer) => layer.sourceRef));
	if (Object.keys(files).some((sourceRef) => !planned.has(sourceRef))) {
		throw new Error("clip_composition_media_overlay_asset_mismatch");
	}
	return input.layers.map((layer, index) => {
		const file = files[layer.sourceRef];
		if (!file) throw new Error("clip_composition_media_overlay_input_missing");
		return { layer, inputIndex: input.firstInputIndex + index, file, args: mediaOverlayInputArgs(layer, file) };
	});
}

/** What a compiled graph says it read, to compare with what the builder pushed. */
export interface ReportedMediaOverlayInput {
	readonly layerId: string;
	readonly sourceRef: string;
	readonly inputIndex: number;
}

/** The graph must read each slice's file at the input index the builder gave it. */
export function assertMediaOverlayInputsBound(bound: readonly BoundMediaOverlayInput[], reported: readonly ReportedMediaOverlayInput[]): void {
	const matches =
		bound.length === reported.length &&
		bound.every((input, index) => {
			const read = reported[index]!;
			return read.layerId === input.layer.id && read.sourceRef === input.layer.sourceRef && read.inputIndex === input.inputIndex;
		});
	if (!matches) throw new Error("clip_composition_media_overlay_asset_mismatch");
}
