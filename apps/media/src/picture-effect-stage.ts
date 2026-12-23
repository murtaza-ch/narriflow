import {
	LIGHT_FIELD_CONSTANTS,
	PICTURE_EFFECT_ANCHOR,
	PICTURE_EFFECT_CONSTANTS,
	pictureEffectCutFrame,
	pictureEffectDefinition,
	pictureEffectMovesPicture,
	pictureEffectProgressIsStep,
	pictureEffectProgressRange,
	pictureEffectWindowTiming,
	printLightField,
	printTrack,
	trackRange,
	type CompositionPictureCoversVisualLayer,
	type CompositionPictureEffectsVisualLayer,
	type CompositionPictureEffectWindow,
	type PictureEffectCoverTracks,
	type PictureEffectTrack,
	type PictureEffectTracks,
} from "@narriflow/composition-plan";
import type { FrameRate } from "@narriflow/validators";

/**
 * The picture-effects stage (ADR 0032; decisions D2-D4, D10, D17, D20 in `.scratch/opus-transitions/decisions.md`).
 *
 * Every value is printed from the effect module's tracks with `printTrack`, the same tracks the Studio preview
 * evaluates; this file only decides which filter carries which track. Nothing here runs outside a window. A layer's
 * stage opens with `fps=F`, the render's output rate, so frame `k` has `t = k / F` even after cuts.
 *
 * Two mechanisms:
 * - `enable`: a filter switched on for its window (zoom `perspective`, `gblur`, Wink's reveal bars, colour covers);
 * - a piece: the window's frames are trimmed out, run through a recipe and concatenated back (Slide, Stretch, Push
 *   in, Light), for recipes that need filters without timeline support. Push in is two pieces, split at the cut frame.
 *   A piece ends in the stage's pixel format and SAR and returns exactly the frames it was given. Every Push in of a
 *   layer runs through the same two chains (`pushInChain`); the other pieces have a chain each.
 */

export type PictureEffectLayer = CompositionPictureEffectsVisualLayer | CompositionPictureCoversVisualLayer;

/** The stage's pixel format: the composed picture enters as yuv420p, SAR 1. */
const STAGE_PIXEL_FORMAT = "yuv420p";
const TICK_EPSILON = 1e-6;
const INVALID = "invalid_clip_composition_picture_effects";
const TAPS = PICTURE_EFFECT_CONSTANTS.pushInRadialTaps;
/** The incoming Push in tile is padded to 2.5x the canvas with mirrored borders, so even scale 0.45 fills the frame. */
const PUSH_IN_PAD = 2.5;

type Canvas = { readonly width: number; readonly height: number };

/** A decimal that never uses exponent notation; negatives are parenthesised so it composes into any expression. */
function num(value: number, digits = 6): string {
	const text = String(Number(value.toFixed(digits)));
	return value < 0 ? `(${text})` : text;
}

/** Progress is a ratio of two times: six decimals would leave p = 0.9999994 on the frame that must be at p = 1. */
const precise = (value: number): string => num(value, 9);

const hexColor = (color: string): string => `0x${color.replace("#", "")}`;

const even = (value: number): number => 2 * Math.round(value / 2);

/** How a Transition reaches the picture when it is not only `enable`d filters. */
type PieceKind = "slide" | "push" | "stretch" | "light";

/** The tracks each mechanism renders; any other picture track on a window is a plan the stage cannot draw. */
const RENDERED_TRACKS: Record<PieceKind | "enable", readonly (keyof PictureEffectTracks)[]> = {
	enable: ["scaleX", "scaleY", "blur", "reveal"],
	slide: ["offsetX", "offsetY", "blurX", "blurY"],
	push: ["scaleX", "scaleY", "radial"],
	stretch: ["preBlurX", "scaleX", "scaleY"],
	light: ["light"],
};

function pieceKindOf(tracks: PictureEffectTracks): PieceKind | null {
	if (tracks.offsetX || tracks.offsetY) return "slide";
	if (tracks.radial) return "push";
	if (tracks.preBlurX) return "stretch";
	if (tracks.light) return "light";
	return null;
}

interface PreparedWindow {
	readonly window: CompositionPictureEffectWindow;
	readonly tracks: PictureEffectTracks;
	/** Frame snapping, the enable bounds and the D13 end rule, from `packages/composition-plan` (the preview reads the same). */
	readonly timing: NonNullable<ReturnType<typeof pictureEffectWindowTiming>>;
	readonly firstFrame: number;
	readonly endFrame: number;
	/** The window's position in the layer, for unique filter names. */
	readonly index: number;
}

class Clock {
	readonly num: number;
	readonly den: number;
	constructor(readonly rate: FrameRate) {
		this.num = rate.numerator;
		this.den = rate.denominator;
	}
	/** The rate as FFmpeg text, `times` the frame rate. */
	text(times = 1): string {
		return this.den === 1 ? `${this.num * times}` : `${this.num * times}/${this.den}`;
	}
	/** Seconds of frame `k`. */
	seconds(frame: number): number {
		return (frame * this.den) / this.num;
	}
	/** An exact expression for the time of frame expression `frame`. */
	frameTime(frame: string): string {
		return this.den === 1 ? `(${frame})/${this.num}` : `(${frame})*${this.den}/${this.num}`;
	}
	/** The half-open window test, on the half-frame between two frames so a one-tick timestamp error cannot flip it. */
	enable(item: PreparedWindow): string {
		return `gte(t,${num(item.timing.enableStartSec)})*lt(t,${num(item.timing.enableEndSec)})`;
	}
}

/**
 * Throws `invalid_clip_composition_picture_effects` when the layer is not what the planner emits: a window outside
 * the layer's active range, `startSec >= endSec`, progress outside 0..1, an effect outside the catalog, a role that
 * contradicts the effect, a picture track on the covers layer, or a cover on the wrong layer. A layer without windows
 * passes: it only sets the frame clock (an Editor Package takes the fades out of its picture and keeps their clock).
 */
export function assertPictureEffectLayer(layer: PictureEffectLayer, canvas: Canvas): void {
	const { destination, activeRange, windows } = layer;
	if (
		destination.x !== 0 ||
		destination.y !== 0 ||
		destination.width !== canvas.width ||
		destination.height !== canvas.height
	) {
		throw new Error(INVALID);
	}
	for (const window of windows) {
		const finite = [window.startSec, window.endSec, window.pStart, window.pEnd, window.durationSec].every(Number.isFinite);
		if (
			!finite ||
			window.startSec >= window.endSec ||
			window.startSec < activeRange.startSec - TICK_EPSILON ||
			window.endSec > activeRange.endSec + TICK_EPSILON ||
			window.pStart < 0 ||
			window.pStart > 1 ||
			window.pEnd < 0 ||
			window.pEnd > 1 ||
			window.durationSec <= 0
		) {
			throw new Error(INVALID);
		}
		let definition;
		try {
			definition = pictureEffectDefinition(window.effect);
		} catch {
			throw new Error(INVALID);
		}
		if (definition.kind !== window.role) throw new Error(INVALID);
		const tracks = definition.tracks(window.durationSec);
		const wanted = layer.kind === "picture_effects" ? "above-footage" : "frame-top";
		if (tracks.covers.some((cover) => cover.layer !== wanted)) throw new Error(INVALID);
		if (layer.kind === "picture_covers" && pictureEffectMovesPicture(tracks)) throw new Error(INVALID);
		if (layer.kind === "picture_effects") {
			// Transitions only use pieces; an Animation is always `enable`d filters on top of which a Transition works.
			const kind = window.role === "transition" ? pieceKindOf(tracks) : null;
			const rendered = RENDERED_TRACKS[kind ?? "enable"];
			const unrendered = (Object.keys(tracks) as (keyof PictureEffectTracks)[]).filter(
				(name) => name !== "outside" && name !== "covers" && tracks[name] !== undefined && !rendered.includes(name),
			);
			if (unrendered.length > 0) throw new Error(INVALID);
			// `perspective` draws a scale of at least 1; anything below shows outside the picture, which only a piece draws.
			if (!kind && [tracks.scaleX, tracks.scaleY].some((track) => track && trackRange(track)[0] < 1)) {
				throw new Error(INVALID);
			}
		}
	}
}

function prepare(layer: PictureEffectLayer, clock: Clock, clipEndSec: number): PreparedWindow[] {
	const prepared: PreparedWindow[] = [];
	layer.windows.forEach((window, index) => {
		const timing = pictureEffectWindowTiming(window, clock.rate, clipEndSec);
		// A window shorter than a frame has no frame to paint.
		if (!timing) return;
		prepared.push({
			window,
			tracks: pictureEffectDefinition(window.effect).tracks(window.durationSec),
			timing,
			firstFrame: timing.firstFrame,
			endFrame: timing.endFrame,
			index,
		});
	});
	return prepared;
}

/** The progress expression of a window at time expression `time`: p(t) clamped to the window's own p range. */
function progress(item: PreparedWindow, time: string): string {
	const { window, timing } = item;
	// A one-frame terminal window whose frame is at or before startSec: pEnd on its only frame (D13).
	if (pictureEffectProgressIsStep(window, timing)) return precise(window.pEnd);
	const span = timing.progressEndSec - window.startSec;
	const raw = `(${time}-${precise(window.startSec)})/${precise(span)}`;
	if (window.pStart === 0 && window.pEnd === 1) return `max(0,min(1,${raw}))`;
	const [lo, hi] = pictureEffectProgressRange(window);
	return `max(${num(lo)},min(${num(hi)},${precise(window.pStart)}+${raw}*${precise(window.pEnd - window.pStart)}))`;
}

const print = (track: PictureEffectTrack, item: PreparedWindow, time: string): string => printTrack(track, progress(item, time));

/**
 * One side of a Transition track: the outgoing keys up to the left-hand key at the cut, or the incoming keys from the
 * right-hand key at it. A piece that holds one side prints only its side, so a frame a hair either side of the cut
 * in floating point still reads its own side.
 */
function trackSide(track: PictureEffectTrack, side: "outgoing" | "incoming"): PictureEffectTrack {
	const { cutAt } = PICTURE_EFFECT_CONSTANTS;
	if (side === "outgoing") {
		const end = track.findIndex((key) => key.at >= cutAt);
		return end < 0 ? track : track.slice(0, end + 1);
	}
	let start = -1;
	track.forEach((key, index) => {
		if (key.at <= cutAt) start = index;
	});
	return start < 0 ? track : track.slice(start);
}

/** A filter-graph chain that may need labelled sub-graphs: filters are joined with commas and flushed on a label. */
class Chain {
	private pending: string[] = [];
	private current: string;
	private counter = 0;
	readonly parts: string[] = [];
	constructor(
		source: string,
		private readonly prefix: string,
	) {
		this.current = source;
	}
	filter(...filters: string[]): void {
		this.pending.push(...filters);
	}
	/** Ends the pending filters on a fresh label and returns the label of the stream to build on. */
	private flush(): string {
		if (this.pending.length === 0) return this.current;
		const label = `[${this.prefix}_${this.counter++}]`;
		this.parts.push(`${this.current}${this.pending.join(",")}${label}`);
		this.pending = [];
		this.current = label;
		return label;
	}
	/** A labelled sub-graph reading the stream so far; `build` returns its parts and the label it leaves the stream on. */
	graph(build: (input: string, label: (name: string) => string) => { parts: string[]; output: string }): void {
		const input = this.flush();
		const local = this.counter++;
		const { parts, output } = build(input, (name) => `[${this.prefix}_${local}_${name}]`);
		this.parts.push(...parts);
		this.current = output;
	}
	finish(output: string): string[] {
		if (this.pending.length > 0) {
			this.parts.push(`${this.current}${this.pending.join(",")}${output}`);
		} else if (this.parts.length > 0 && this.parts[this.parts.length - 1]!.endsWith(this.current)) {
			// The last sub-graph already ended on the stream we hand on: name it `output` instead of adding a filter.
			const last = this.parts.length - 1;
			this.parts[last] = `${this.parts[last]!.slice(0, -this.current.length)}${output}`;
		} else {
			this.parts.push(`${this.current}null${output}`);
		}
		return this.parts;
	}
}

/** A sendcmd argument keeps its commas (the command separator) as `\\,`: the option parser eats one level of backslash, sendcmd's own parser the next. */
const sendcmdArgument = (expression: string): string => expression.replace(/,/g, "\\\\,");

/**
 * A Gaussian whose sigma follows `sigma` (an expression of sendcmd's frame time `T`) on frames in `[startSec,
 * endSec)`: `sendcmd` into a named `gblur`. `axis` picks isotropic, horizontal-only or vertical-only.
 */
function gaussian(options: {
	name: string;
	sigma: string;
	startSec: number;
	endSec: number;
	axis: "both" | "x" | "y";
	enable?: string;
}): string[] {
	const expr = sendcmdArgument(`max(0.01,${options.sigma})`);
	const interval = `${num(Math.max(0, options.startSec))}-${num(options.endSec)}`;
	// FFmpeg `gblur` copies `sigmaV = sigma` once at init when `sigmaV < 0` and never refreshes `sigmaV` on runtime
	// `sigma` commands, so isotropic blur must command both axes explicitly.
	const command =
		options.axis === "both"
			? `[expr] gblur@${options.name} sigma ${expr}, [expr] gblur@${options.name} sigmaV ${expr}`
			: `[expr] gblur@${options.name} ${options.axis === "y" ? "sigmaV" : "sigma"} ${expr}`;
	const initial = options.axis === "x" ? "sigma=0.01:sigmaV=0" : options.axis === "y" ? "sigma=0:sigmaV=0.01" : "sigma=0.01";
	// sendcmd's interval cannot start before 0 (a window at the clip start has its enable bound half a frame before it).
	return [
		`sendcmd=c='${interval} ${command}'`,
		`gblur@${options.name}=${initial}:steps=3${options.enable ? `:enable='${options.enable}'` : ""}`,
	];
}

/**
 * A `scale` whose output size changes every frame re-creates its scaler each frame; `threads=1` keeps that from
 * starting a thread pool every time (2.9 s against 0.4 s for one Push in window at 270x480).
 */
const PER_FRAME_SCALE = "eval=frame:flags=bilinear:threads=1";

/** A zoom: `perspective` maps the centred `1 / S` rectangle onto the canvas. `perspective` has no `t`; it reads `(in - 1) / F`. */
function perspectiveFilter(item: PreparedWindow, canvas: Canvas, clock: Clock): string | null {
	const { scaleX, scaleY } = item.tracks;
	if (!scaleX && !scaleY) return null;
	const time = clock.frameTime("in-1");
	if (PICTURE_EFFECT_ANCHOR.x !== 0.5 || PICTURE_EFFECT_ANCHOR.y !== 0.5) throw new Error("picture effect zoom expects a centred anchor");
	const axis = (track: PictureEffectTrack | undefined, size: number, anchor: number) => {
		if (!track) return { start: "0", end: `${size}` };
		// Centred, so each corner prints the scale once: anchor (1 -/+ 1 / S).
		const scale = print(track, item, time);
		return { start: `(${num(size * anchor)}*(1-1/${scale}))`, end: `(${num(size * anchor)}*(1+1/${scale}))` };
	};
	const x = axis(scaleX, canvas.width, PICTURE_EFFECT_ANCHOR.x);
	const y = axis(scaleY, canvas.height, PICTURE_EFFECT_ANCHOR.y);
	return (
		`perspective=eval=frame:x0='${x.start}':y0='${y.start}':x1='${x.end}':y1='${y.start}'` +
		`:x2='${x.start}':y2='${y.end}':x3='${x.end}':y3='${y.end}':interpolation=linear:enable='${clock.enable(item)}'`
	);
}

/** The isotropic blur of an `enable`d window (Blur, Wink). */
function blurFilters(item: PreparedWindow, canvas: Canvas, clock: Clock, name: string): string[] {
	if (!item.tracks.blur) return [];
	return gaussian({
		name,
		sigma: `${canvas.width}*${print(item.tracks.blur, item, "T")}`,
		startSec: item.timing.enableStartSec,
		endSec: item.timing.enableEndSec,
		axis: "both",
		enable: clock.enable(item),
	});
}

/** A source of `frames` frames on the stage clock, starting at frame `first`: frames only for the window. */
function windowSource(clock: Clock, frames: number, first: number, filter: string, rate = 1): string {
	// Frames j / (rate F) for j < frames * rate: the duration ends half a frame after the last one.
	const duration = num(clock.seconds(frames - 0.5 / rate));
	return `${filter}:r=${clock.text(rate)}:d=${duration}${first > 0 ? `,setpts=PTS+${first * rate}` : ""}`;
}

/**
 * Wink's reveal: two black bars with a feathered edge closing from the bottom and the top. A 2-pixel-wide bar whose
 * alpha ramps over `2 × softness × H` (smoothstep) is scaled to the canvas; the top bar is its vertical mirror.
 * `overlay` of the two gives the product of the two masks, as `pictureEffectRevealAlpha` says.
 */
function revealGraph(chain: Chain, item: PreparedWindow, canvas: Canvas, clock: Clock): void {
	const reveal = item.tracks.reveal;
	if (!reveal) return;
	const { softness } = PICTURE_EFFECT_CONSTANTS.wink;
	const { height, width } = canvas;
	const ramp = `min(1,max(0,(Y+0.5)/${num(2 * softness * height)}))`;
	const alpha = `255*${ramp}*${ramp}*(3-2*${ramp})`;
	// The bottom bar's top edge: (e - softness) H with e = -softness + (1 + 2 softness) reveal.
	const top = `round(${height}*(${num(1 + 2 * softness)}*${print(reveal, item, "t")}-${num(2 * softness)}))`;
	const tail = `eval=frame:eof_action=pass:repeatlast=0:shortest=0:enable='${clock.enable(item)}'`;
	const frames = item.endFrame - item.firstFrame;
	chain.graph((input, label) => {
		const bottom = label("bb");
		const flip = label("bf");
		const topBar = label("bt");
		const middle = label("bm");
		const output = label("o");
		return {
			parts: [
				`${windowSource(clock, frames, item.firstFrame, `color=c=black:s=2x${height}`)},format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='${alpha}',scale=${width}:${height}:flags=neighbor,split=2${bottom}${flip}`,
				`${flip}vflip${topBar}`,
				`${input}${bottom}overlay=x=0:y='${top}':${tail}${middle}`,
				`${middle}${topBar}overlay=x=0:y='-${top}':${tail}${output}`,
			],
			output,
		};
	});
}

/** A colour cover: a 2x2 source whose alpha follows the printed track, scaled to the canvas, overlaid in its window. */
function coverGraph(chain: Chain, cover: PictureEffectCoverTracks, item: PreparedWindow, canvas: Canvas, clock: Clock): void {
	const frames = item.endFrame - item.firstFrame;
	const alpha = print(cover.alpha, item, "T");
	chain.graph((input, label) => {
		const layerLabel = label("c");
		const output = label("o");
		return {
			parts: [
				`${windowSource(clock, frames, item.firstFrame, `color=c=${hexColor(cover.color)}:s=2x2`)},format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='round(255*max(0,min(1,${alpha})))',scale=${canvas.width}:${canvas.height}:flags=neighbor${layerLabel}`,
				`${input}${layerLabel}overlay=eof_action=pass:repeatlast=0:shortest=0:enable='${clock.enable(item)}'${output}`,
			],
			output,
		};
	});
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

interface PieceContext {
	readonly item: PreparedWindow;
	/** The piece's first frame on the stage clock; its own frames restart at 0. */
	readonly start: number;
	readonly frames: number;
	readonly canvas: Canvas;
	readonly clock: Clock;
	readonly name: string;
}

type Recipe = (input: string, label: (name: string) => string, context: PieceContext) => { parts: string[]; output: string };

/** Time on the stage clock of the piece's own time expression `local`. */
const stageTime = (context: PieceContext, local: string): string =>
	context.start > 0 ? `(${local}+${context.clock.frameTime(`${context.start}`)})` : local;

/** A black canvas of `frames` frames, at `rate` times the stage rate. */
const blackCanvas = (clock: Clock, canvas: Canvas, frames: number, rate = 1): string =>
	windowSource(clock, frames, 0, `color=c=black:s=${canvas.width}x${canvas.height}`, rate);

/** Slide: a strip [mirror | picture | mirror] cropped by the offset, then the one-axis Gaussian. */
const slideRecipe: Recipe = (input, label, context) => {
	const { item, canvas } = context;
	const horizontal = item.tracks.offsetX !== undefined;
	const offset = (horizontal ? item.tracks.offsetX : item.tracks.offsetY)!;
	const blur = horizontal ? item.tracks.blurX : item.tracks.blurY;
	const time = stageTime(context, "t");
	const size = horizontal ? canvas.width : canvas.height;
	const crop = `${size}-${size}*${print(offset, item, time)}`;
	const picture = label("v");
	const copy = label("c");
	const first = label("m1");
	const second = label("m2");
	const output = label("o");
	const blurFilters = blur
		? gaussian({
				name: context.name,
				sigma: `${canvas.width}*${print(blur, item, stageTime(context, "T"))}`,
				startSec: 0,
				endSec: context.clock.seconds(context.frames),
				axis: horizontal ? "x" : "y",
			})
		: [];
	return {
		parts: [
			`${input}split=2${picture}${copy}`,
			`${copy}${horizontal ? "hflip" : "vflip"},split=2${first}${second}`,
			`${first}${picture}${second}${horizontal ? "hstack" : "vstack"}=inputs=3,crop=w=${canvas.width}:h=${canvas.height}:${horizontal ? `x='${crop}':y=0` : `x=0:y='${crop}'`}${blurFilters.length ? `,${blurFilters.join(",")}` : ""}${output}`,
		],
		output,
	};
};

/** Stretch: the horizontal pre-blur, an anisotropic scale per frame, centred on a black canvas (black bands above and below). */
const stretchRecipe: Recipe = (input, label, context) => {
	const { item, canvas, clock } = context;
	const time = stageTime(context, "t");
	const { scaleX, scaleY, preBlurX } = item.tracks;
	const size = (track: PictureEffectTrack | undefined, extent: number) =>
		track ? `'2*round(${num(extent / 2)}*${print(track, item, time)})'` : `${extent}`;
	const scaled = label("s");
	const base = label("b");
	const output = label("o");
	const blur = preBlurX
		? gaussian({
				name: context.name,
				sigma: `${canvas.width}*${print(preBlurX, item, stageTime(context, "T"))}`,
				startSec: 0,
				endSec: clock.seconds(context.frames),
				axis: "x",
			})
		: [];
	return {
		parts: [
			`${input}${[...blur, `scale=w=${size(scaleX, canvas.width)}:h=${size(scaleY, canvas.height)}:${PER_FRAME_SCALE}`].join(",")}${scaled}`,
			`${blackCanvas(clock, canvas, context.frames)}${base}`,
			`${base}${scaled}overlay=x='(W-w)/2':y='(H-h)/2':eval=frame:shortest=1${output}`,
		],
		output,
	};
};

type PushSide = "outgoing" | "incoming";

/** One side of a Push in, and the label its frames leave the shared chain on. */
interface PushPiece extends DrawnPiece {
	readonly output: string;
}

/**
 * How many frames after a window the shared Push in chain also reads. `trim` ends a piece when the frame after it
 * arrives, and `fps` hands on a frame's taps when the next frame arrives. Without them a window would end only when the
 * next one starts, and the picture in between would wait in memory.
 */
const PUSH_IN_RELEASE_FRAMES = 2;

/** FFmpeg refuses an expression nested more than 100 deep, and a plain sum nests once per term: sum in groups. */
function sum(terms: readonly string[]): string {
	const size = 16;
	if (terms.length <= size) return terms.join("+");
	const groups = Array.from({ length: Math.ceil(terms.length / size) }, (_, group) => terms.slice(group * size, (group + 1) * size));
	return groups.map((group) => `(${group.join("+")})`).join("+");
}

/**
 * Push in, one side of every window: each frame is drawn at 11 scales `M = S (1 + radial k / 5)`, k = -5..5, centred on
 * black and averaged (`fps = 11F`, `scale`, `overlay`, `tmix`, keep the 11th of each frame's taps, back on the 1 / F
 * grid). The incoming side first pads the picture to 2.5x the canvas with mirrored borders, so a scale below 1 shows
 * the mirrored neighbours, as OpusClip's tile does.
 *
 * All windows share the chain, because FFmpeg keeps a filter's frame buffers until the command ends: one chain per
 * window made memory grow with every Push in. The chain reads only the windows' frames, numbered without gaps; each
 * window's progress is computed from its own frames, and `trim` hands each window back its own. The tracks are the
 * same for every window: a Push in's do not depend on its length.
 */
function pushInChain(
	side: PushSide,
	windows: readonly PushPiece[],
	input: string,
	label: (name: string) => string,
	canvas: Canvas,
	clock: Clock,
): string[] {
	// The tap index comes from the timestamp, not a frame counter: `scale`'s `n` counts from 1 in FFmpeg 7.1.
	const tapIndex = `round(t*${clock.text(TAPS)})`;
	const tap = `(mod(${tapIndex},${TAPS})-${(TAPS - 1) / 2})/${(TAPS - 1) / 2}`;
	// Variable 3 holds the frame's number in the chain, variable 4 its progress (`printTrack` uses 0 to 2).
	const reads: string[] = [];
	const progresses: string[] = [];
	const trims: string[] = [];
	let frames = 0;
	let readEnd = 0;
	windows.forEach(({ item, start, end, output }, index) => {
		// A window right behind the one before it starts inside the frames already read.
		const first = frames - Math.max(0, readEnd - start);
		const last = first + end - start - 1;
		const from = Math.max(start, readEnd);
		readEnd = end + PUSH_IN_RELEASE_FRAMES;
		frames += readEnd - from;
		reads.push(`between(n,${from},${readEnd - 1})`);
		const frame = start > first ? `ld(3)+${start - first}` : "ld(3)";
		progresses.push(`between(ld(3),${first},${last})*${progress(item, clock.frameTime(frame))}`);
		trims.push(`${label(`t${index}`)}trim=start_frame=${first}:end_frame=${last + 1},setpts=PTS-STARTPTS${output}`);
	});
	const p = `st(4,0*st(3,floor(${tapIndex}/${TAPS}))+${sum(progresses)})`;
	const { scaleX, radial: smear } = windows[0]!.item.tracks;
	const scale = printTrack(trackSide(scaleX!, side), p);
	const radial = printTrack(trackSide(smear!, side), "ld(4)");
	let pad = "";
	let width = canvas.width;
	if (side === "incoming") {
		const left = even(((PUSH_IN_PAD - 1) / 2) * canvas.width);
		const top = even(((PUSH_IN_PAD - 1) / 2) * canvas.height);
		width = canvas.width + 2 * left;
		const height = canvas.height + 2 * top;
		pad = `pad=${width}:${height}:${left}:${top},fillborders=left=${left}:right=${left}:top=${top}:bottom=${top}:mode=mirror,`;
	}
	const scaled = label("s");
	const base = label("b");
	return [
		// The canvas goes first: FFmpeg gives ready filters their turn in graph order, and listed after `scale` it is so late
		// that dozens of enlarged taps wait for it when the clip also has media overlays.
		`${blackCanvas(clock, canvas, frames, TAPS)}${base}`,
		`${input}select='${sum(reads)}',settb=${clock.den}/${clock.num},setpts=N,${pad}fps=${clock.text(TAPS)},scale=w='2*round(${num(width / 2)}*${scale}*(1+${radial}*${tap}))':h=-2:${PER_FRAME_SCALE}${scaled}`,
		`${base}${scaled}overlay=x='(W-w)/2':y='(H-h)/2':eval=frame:shortest=1,tmix=frames=${TAPS},select='eq(mod(round(t*${clock.text(TAPS)}),${TAPS}),${TAPS - 1})',setpts='PTS-${TAPS - 1}/(${clock.text(TAPS)}*TB)',format=${STAGE_PIXEL_FORMAT},setsar=1,split=${windows.length}${windows.map((_, index) => label(`t${index}`)).join("")}`,
		...trims,
	];
}

/**
 * Light: the shaped field `L = smoothstep(0, .15, field) × intensity` at a tenth of the canvas (`printLightField`, drawn
 * once per window), then, in RGB, a straight overlay of the tint at alpha `0.7 L` (the mix) and `blend=addition` of
 * `L (0.52 tint + (0.1, 0.05, 0))` (the added light). One premultiplied overlay would do both in one full-frame pass,
 * but FFmpeg's premultiplied blend subtracts 16 from the layer, so it cannot add more than 239: dark channels under the
 * light's core would stop short of the bloom.
 */
const lightRecipe: Recipe = (input, label, context) => {
	const { item, canvas, clock } = context;
	const light = item.tracks.light!;
	const { blendStrength, addLightStrength, warmOffset } = LIGHT_FIELD_CONSTANTS;
	const fieldWidth = Math.max(2, Math.round(canvas.width / 10));
	const fieldHeight = Math.max(2, Math.round(canvas.height / 10));
	const time = stageTime(context, "T");
	const intensity = print(light.intensity, item, time);
	const tint = light.tint.map((channel) => print(channel, item, time));
	const field = printLightField("(X+0.5)/W", "1-(Y+0.5)/H");
	const picture = label("v");
	const fieldFrame = label("f");
	const fieldClock = label("k");
	const mixSource = label("ms");
	const addSource = label("as");
	const mixLayer = label("m");
	const addLayer = label("a");
	const mixed = label("x");
	const output = label("o");
	const channels = ["r", "g", "b"] as const;
	return {
		parts: [
			`${input}format=gbrp${picture}`,
			// The field does not change over time: one frame of it, repeated by `blend` (repeatlast) and scaled by intensity.
			`${windowSource(clock, 1, 0, `color=c=black:s=${fieldWidth}x${fieldHeight}`)},format=gray,geq=lum='255*${field}'${fieldFrame}`,
			`${windowSource(clock, context.frames, 0, `color=c=black:s=${fieldWidth}x${fieldHeight}`)},format=gray${fieldClock}`,
			// L into alpha, the tint into RGB: the mix layer keeps the tint at alpha 0.7 L, the add layer is L (0.52 tint + warm).
			`${fieldClock}${fieldFrame}blend=all_expr='min(255,B*${intensity})',format=gbrap,geq=${channels.map((channel, index) => `${channel}='255*${tint[index]}'`).join(":")}:a='r(X,Y)',split=2${mixSource}${addSource}`,
			`${mixSource}geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${num(blendStrength)}*alpha(X,Y)',scale=${canvas.width}:${canvas.height}:flags=bilinear${mixLayer}`,
			`${addSource}geq=${channels.map((channel, index) => `${channel}='alpha(X,Y)*(${num(addLightStrength)}/255*${channel}(X,Y)+${num(warmOffset[index]!)})'`).join(":")},format=gbrp,scale=${canvas.width}:${canvas.height}:flags=bilinear${addLayer}`,
			`${picture}${mixLayer}overlay=format=gbrp:shortest=1${mixed}`,
			`${mixed}${addLayer}blend=all_mode=addition:shortest=1${output}`,
		],
		output,
	};
};

/** Frames of a window, drawn by a recipe of their own or by one side of the shared Push in chain. */
interface DrawnPiece {
	readonly start: number;
	readonly end: number;
	readonly item: PreparedWindow;
	readonly draw: Recipe | PushSide;
}

/** Frames between the windows, handed on as they are; the last piece runs to the end of the picture. */
interface PlainPiece {
	readonly start: number;
	readonly end: number | null;
	readonly draw: null;
}

/** The pieces of the windows that need one, with the plain pieces between them; windows may not overlap in frames. */
function piecesOf(items: readonly PreparedWindow[], clock: Clock): (DrawnPiece | PlainPiece)[] {
	const drawn: DrawnPiece[] = [];
	for (const item of items) {
		const kind = pieceKindOf(item.tracks)!;
		if (kind === "push") {
			const cut = pictureEffectCutFrame(item.window, item.timing, clock.rate) ?? item.endFrame;
			if (cut > item.firstFrame) drawn.push({ start: item.firstFrame, end: cut, item, draw: "outgoing" });
			if (cut < item.endFrame) drawn.push({ start: cut, end: item.endFrame, item, draw: "incoming" });
			continue;
		}
		const draw = kind === "slide" ? slideRecipe : kind === "stretch" ? stretchRecipe : lightRecipe;
		drawn.push({ start: item.firstFrame, end: item.endFrame, item, draw });
	}
	drawn.sort((a, b) => a.start - b.start);
	const pieces: (DrawnPiece | PlainPiece)[] = [];
	let cursor = 0;
	for (const piece of drawn) {
		if (piece.start < cursor) throw new Error(INVALID);
		if (piece.start > cursor) pieces.push({ start: cursor, end: piece.start, draw: null });
		pieces.push(piece);
		cursor = piece.end;
	}
	pieces.push({ start: cursor, end: null, draw: null });
	return pieces;
}

/** Every piece window of the layer in one trim / recipe / concat group. */
function pieceGroup(chain: Chain, items: readonly PreparedWindow[], canvas: Canvas, clock: Clock, prefix: string): void {
	if (items.length === 0) return;
	const pieces = piecesOf(items, clock);
	chain.graph((input, label) => {
		const parts: string[] = [];
		const branches: string[] = [];
		const branch = (name: string) => {
			branches.push(label(name));
			return label(name);
		};
		const pushes: Record<PushSide, PushPiece[]> = { outgoing: [], incoming: [] };
		const outputs = pieces.map((piece, index) => {
			const { start, end } = piece;
			const output = label(`p${index}`);
			if (piece.draw === "outgoing" || piece.draw === "incoming") {
				pushes[piece.draw].push({ ...piece, output });
				return output;
			}
			const trim = [...(start > 0 ? [`start_frame=${start}`] : []), ...(end === null ? [] : [`end_frame=${end}`])].join(":");
			const trimmed = `${branch(`s${index}`)}trim=${trim},setpts=PTS-STARTPTS`;
			if (!piece.draw) {
				parts.push(`${trimmed}${output}`);
				return output;
			}
			const recipeInput = label(`i${index}`);
			parts.push(`${trimmed}${recipeInput}`);
			const built = piece.draw(recipeInput, (name) => label(`${index}_${name}`), {
				item: piece.item,
				start,
				frames: piece.end - start,
				canvas,
				clock,
				name: `${prefix}_piece${index}`,
			});
			parts.push(...built.parts);
			parts.push(`${built.output}format=${STAGE_PIXEL_FORMAT},setsar=1${output}`);
			return output;
		});
		for (const side of ["outgoing", "incoming"] as const) {
			if (pushes[side].length === 0) continue;
			parts.push(...pushInChain(side, pushes[side], branch(side), (name) => label(`${side}_${name}`), canvas, clock));
		}
		parts.unshift(`${input}split=${branches.length}${branches.join("")}`);
		const joined = label("o");
		// A one-frame piece gets zero duration from `concat`, so the next piece would share its PTS and `fps=F` would
		// drop a frame; restamping on the exact `1/F` timebase before `fps=F` keeps every frame on its integer grid.
		parts.push(`${outputs.join("")}concat=n=${pieces.length}:v=1:a=0,settb=${clock.den}/${clock.num},setpts=N,fps=${clock.text()}${joined}`);
		return { parts, output: joined };
	});
}

/**
 * The filter parts of one picture layer, from `source` to `output`. `stageClock` puts `fps=F` first; only the first
 * picture stage of a render needs it, the clock survives the stages between them.
 *
 * `picture_effects`: Animation zooms first, then the Transitions (pieces, then blur and reveal), then the covers
 * (D11: the Transition works on the animated picture). `picture_covers`: only covers, each over everything below it.
 */
export function pictureEffectStageParts(input: {
	layer: PictureEffectLayer;
	canvas: Canvas;
	fps: FrameRate;
	/** The composition's duration; a window that reaches it ends on the last frame. */
	clipEndSec: number;
	source: string;
	output: string;
	prefix: string;
	stageClock: boolean;
}): string[] {
	const clock = new Clock(input.fps);
	const chain = new Chain(input.source, input.prefix);
	if (input.stageClock) chain.filter(`fps=${clock.text()}`);
	const windows = prepare(input.layer, clock, input.clipEndSec);
	const animations = windows.filter((item) => item.window.role === "animation");
	const transitions = windows.filter((item) => item.window.role === "transition");
	if (input.layer.kind === "picture_effects") {
		const name = (item: PreparedWindow) => `${input.prefix}_blur${item.index}`;
		for (const item of animations) {
			const perspective = perspectiveFilter(item, input.canvas, clock);
			if (perspective) chain.filter(perspective);
			chain.filter(...blurFilters(item, input.canvas, clock, name(item)));
			revealGraph(chain, item, input.canvas, clock);
		}
		const pieces = transitions.filter((item) => pieceKindOf(item.tracks));
		pieceGroup(chain, pieces, input.canvas, clock, input.prefix);
		for (const item of transitions) {
			if (pieceKindOf(item.tracks)) continue;
			const perspective = perspectiveFilter(item, input.canvas, clock);
			if (perspective) chain.filter(perspective);
			chain.filter(...blurFilters(item, input.canvas, clock, name(item)));
			revealGraph(chain, item, input.canvas, clock);
		}
	}
	for (const item of [...animations, ...transitions]) {
		for (const cover of item.tracks.covers) coverGraph(chain, cover, item, input.canvas, clock);
	}
	return chain.finish(input.output);
}

