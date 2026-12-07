import { describe, expect, test } from "bun:test";
import { mediaOverlayGeometry, type CompositionMediaOverlayVisualLayer } from "@narriflow/composition-plan";
import {
	assertMediaOverlayInputsBound,
	bindMediaOverlayInputs,
	mediaOverlayChain,
	mediaOverlayFilterParts,
	mediaOverlayInputArgs,
	mediaOverlayRotationFilters,
} from "./media-overlay-stage";

const canvas = { width: 1080, height: 1920 };

function layer(over: {
	kind?: CompositionMediaOverlayVisualLayer["mediaKind"];
	source?: { width: number; height: number };
	crop?: { x: number; y: number; width: number; height: number };
	rotationDeg?: number;
	range?: [number, number];
	sourceStartSec?: number;
	sourceRef?: string;
	id?: string;
}): CompositionMediaOverlayVisualLayer {
	const source = over.source ?? { width: 1600, height: 1200 };
	return {
		id: over.id ?? "layer:media-overlay:o:t",
		kind: "media-overlay",
		overlayId: "o",
		mediaKind: over.kind ?? "image",
		sourceRef: over.sourceRef ?? "visual_asset:one",
		activeRange: { startSec: over.range?.[0] ?? 1, endSec: over.range?.[1] ?? 3 },
		sourceStartSec: over.sourceStartSec ?? 0,
		loopDurationSec: null,
		geometry: mediaOverlayGeometry({
			canvas,
			source,
			centerXPct: 50,
			centerYPct: 50,
			scale: 0.8,
			rotationDeg: over.rotationDeg ?? 0,
			crop: over.crop ?? { x: 0, y: 0, width: 1, height: 1 },
		}),
		audio: "none",
		destination: { x: 0, y: 0, ...canvas },
		zIndex: 28,
	};
}

describe("a still image", () => {
	test("reads one frame, upright, in the plan's order, with no crop for a full crop", () => {
		const still = layer({});
		expect(mediaOverlayChain(still, {})).toEqual(["format=rgba", "scale=864:648:flags=lanczos"]);
		expect(mediaOverlayInputArgs(still, { path: "/tmp/a.png" })).toEqual(["-noautorotate", "-i", "/tmp/a.png"]);
		expect(mediaOverlayFilterParts({ layer: still, inputIndex: 3, source: "[base]", output: "[out]", label: "[ov]" })).toEqual([
			"[3:v]format=rgba,scale=864:648:flags=lanczos[ov]",
			`[base][ov]overlay=108:636:enable='gte(t,1)*lt(t,3)'[out]`,
		]);
	});

	test("a partial crop is cut after the orientation and format, exactly", () => {
		const still = layer({ crop: { x: 0.1, y: 0.2, width: 0.6, height: 0.5 } });
		expect(still.geometry.crop).toEqual({ x: 160, y: 240, width: 960, height: 600 });
		expect(mediaOverlayChain(still, { orientation: 6 })).toEqual([
			"transpose=clock",
			"format=rgba",
			"crop=960:600:160:240:exact=1",
			`scale=${still.geometry.size.width}:${still.geometry.size.height}:flags=lanczos`,
		]);
	});

	test.each([
		[undefined, []],
		[1, []],
		[2, ["hflip"]],
		[3, ["hflip", "vflip"]],
		[4, ["vflip"]],
		[5, ["transpose=cclock_flip"]],
		[6, ["transpose=clock"]],
		[7, ["transpose=clock_flip"]],
		[8, ["transpose=cclock"]],
	])("EXIF orientation %p becomes %p before anything else", (orientation, filters) => {
		expect(mediaOverlayChain(layer({}), { orientation }).slice(0, filters.length + 1)).toEqual([...filters, "format=rgba"]);
	});
});

describe("a video", () => {
	const video = layer({ kind: "video", source: { width: 1280, height: 720 }, crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, range: [2, 5], sourceStartSec: 3.5 });

	test("reads its own window silently, with autorotate left on", () => {
		const args = mediaOverlayInputArgs(video, { path: "/tmp/v.mp4" });
		expect(args).toEqual(["-ss", "3.5", "-t", "3", "-an", "-i", "/tmp/v.mp4"]);
		expect(args).not.toContain("-noautorotate");
		expect(args).not.toContain("-loop");
	});

	test("is normalised to the displayed size before the crop, and starts at its own time", () => {
		expect(video.geometry.crop).toEqual({ x: 320, y: 180, width: 640, height: 360 });
		expect(mediaOverlayChain(video, {})).toEqual([
			"scale=1280:720:flags=lanczos",
			"setsar=1",
			"format=rgba",
			"crop=640:360:320:180:exact=1",
			`scale=${video.geometry.size.width}:${video.geometry.size.height}:flags=lanczos`,
			"setpts=PTS-STARTPTS+2/TB",
		]);
	});

	test("an HDR video is tone-mapped first and never fitted or padded to the canvas", () => {
		const chain = mediaOverlayChain(video, { hdrChain: "zscale=tin=smpte2084" });
		expect(chain[0]).toBe("zscale=tin=smpte2084");
		expect(chain[1]).toBe("scale=1280:720:flags=lanczos");
		expect(chain.join(",")).not.toMatch(/pad=|fps=|force_original_aspect_ratio/);
	});

	test("hands the picture back at its end instead of holding the last frame", () => {
		const [, overlay] = mediaOverlayFilterParts({ layer: video, inputIndex: 2, source: "[a]", output: "[b]", label: "[v]" });
		expect(overlay).toMatch(/overlay=-?\d+:-?\d+:enable='gte\(t,2\)\*lt\(t,5\)':eof_action=pass\[b\]$/);
	});

	test("takes a window that ends exactly at the source's end", () => {
		expect(mediaOverlayInputArgs(layer({ kind: "video", range: [1, 6], sourceStartSec: 15 }), { path: "/tmp/v.mp4" })).toEqual(["-ss", "15", "-t", "5", "-an", "-i", "/tmp/v.mp4"]);
	});

	test("the displayed size, not the coded size, is what the scale and crop use", () => {
		// A portrait phone clip stored 1920x1080 with a 90 degree flag, and an anamorphic 960x540 at 2:1, both display 1080x1920 / 1920x540.
		const portrait = layer({ kind: "video", source: { width: 1080, height: 1920 }, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } });
		expect(mediaOverlayChain(portrait, {}).slice(0, 4)).toEqual(["scale=1080:1920:flags=lanczos", "setsar=1", "format=rgba", "crop=540:960:0:0:exact=1"]);
		const anamorphic = layer({ kind: "video", source: { width: 1920, height: 540 }, crop: { x: 0, y: 0, width: 0.5, height: 0.5 } });
		expect(mediaOverlayChain(anamorphic, {}).slice(0, 4)).toEqual(["scale=1920:540:flags=lanczos", "setsar=1", "format=rgba", "crop=960:270:0:0:exact=1"]);
	});
});

describe("rotation", () => {
	test.each([
		[0, []],
		[90, ["transpose=1"]],
		[-90, ["transpose=2"]],
		[180, ["hflip", "vflip"]],
	])("%p degrees is %p", (rotationDeg, filters) => {
		expect(mediaOverlayRotationFilters(layer({ rotationDeg }).geometry)).toEqual(filters);
	});

	test("any other angle is a clockwise rotate into the plan's box with a transparent fill", () => {
		const turned = layer({ rotationDeg: 30 });
		const { box } = turned.geometry;
		expect(mediaOverlayRotationFilters(turned.geometry)).toEqual([`rotate=a=0.52359878:ow=${box.width}:oh=${box.height}:c=black@0:bilinear=1`]);
		expect(mediaOverlayRotationFilters(layer({ rotationDeg: -30 }).geometry)[0]).toContain("rotate=a=-0.52359878:");
	});

	test("every number is a plain decimal", () => {
		const turned = layer({ rotationDeg: 0.1, range: [0.0000004, 1e-7 + 2], sourceStartSec: 0 });
		const text = mediaOverlayFilterParts({ layer: turned, inputIndex: 1, source: "[a]", output: "[b]", label: "[c]" }).join(";");
		expect(text).not.toMatch(/\de[+-]?\d/);
		expect(text).toContain("gte(t,0)*lt(t,2)");
	});

	test("a box hanging off the frame keeps its negative position", () => {
		const turned = layer({ rotationDeg: 90, source: { width: 1200, height: 1600 } });
		expect(turned.geometry.box.x).toBeLessThan(0);
		expect(mediaOverlayFilterParts({ layer: turned, inputIndex: 1, source: "[a]", output: "[b]", label: "[c]" })[1]).toContain(`overlay=${turned.geometry.box.x}:${turned.geometry.box.y}:`);
	});
});

describe("binding files to layer slices", () => {
	const a = layer({ id: "layer:a", sourceRef: "visual_asset:a" });
	const b = layer({ id: "layer:b", sourceRef: "visual_asset:b", kind: "video" });
	const a2 = layer({ id: "layer:a2", sourceRef: "visual_asset:a", range: [4, 5] });
	const files = { "visual_asset:a": { path: "/tmp/a.png" }, "visual_asset:b": { path: "/tmp/b.mp4" } };

	test("gives every slice its own input, numbered from the first free index, even for a reused file", () => {
		const bound = bindMediaOverlayInputs({ layers: [a, b, a2], files, firstInputIndex: 4 });
		expect(bound.map((input) => [input.layer.id, input.inputIndex])).toEqual([["layer:a", 4], ["layer:b", 5], ["layer:a2", 6]]);
		expect(bound[2]!.args).toEqual(["-noautorotate", "-i", "/tmp/a.png"]);
	});

	test("a planned layer with no file is refused", () => {
		expect(() => bindMediaOverlayInputs({ layers: [a, b], files: { "visual_asset:a": { path: "/tmp/a.png" } }, firstInputIndex: 1 })).toThrow("clip_composition_media_overlay_input_missing");
		expect(() => bindMediaOverlayInputs({ layers: [a], files: undefined, firstInputIndex: 1 })).toThrow("clip_composition_media_overlay_input_missing");
	});

	test("a file no layer reads is refused", () => {
		expect(() => bindMediaOverlayInputs({ layers: [a], files, firstInputIndex: 1 })).toThrow("clip_composition_media_overlay_asset_mismatch");
		expect(() => bindMediaOverlayInputs({ layers: [], files, firstInputIndex: 1 })).toThrow("clip_composition_media_overlay_asset_mismatch");
	});

	test("an animated image is not drawn by this stage", () => {
		const gif = layer({ kind: "animated-image", sourceRef: "visual_asset:g" });
		expect(() => bindMediaOverlayInputs({ layers: [gif], files: { "visual_asset:g": { path: "/tmp/g.gif" } }, firstInputIndex: 1 })).toThrow("clip_composition_media_overlay_kind_unsupported");
	});

	test("the compiled graph must read each file at the index it was given", () => {
		const bound = bindMediaOverlayInputs({ layers: [a, b], files, firstInputIndex: 2 });
		const read = bound.map((input) => ({ layerId: input.layer.id, sourceRef: input.layer.sourceRef, inputIndex: input.inputIndex }));
		expect(() => assertMediaOverlayInputsBound(bound, read)).not.toThrow();
		expect(() => assertMediaOverlayInputsBound(bound, [{ ...read[0]!, inputIndex: 9 }, read[1]!])).toThrow("clip_composition_media_overlay_asset_mismatch");
		expect(() => assertMediaOverlayInputsBound(bound, [{ ...read[0]!, sourceRef: "visual_asset:b" }, read[1]!])).toThrow("clip_composition_media_overlay_asset_mismatch");
		expect(() => assertMediaOverlayInputsBound(bound, read.slice(1))).toThrow("clip_composition_media_overlay_asset_mismatch");
	});
});
