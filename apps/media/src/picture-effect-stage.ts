import {
	PICTURE_EFFECT_ANCHOR,
	pictureEffectDefinition,
	pictureEffectProgressIsStep,
	pictureEffectProgressRange,
	pictureEffectWindowTiming,
	printFfmpegExpression,
	type CompositionPictureCoversVisualLayer,
	type CompositionPictureEffectsVisualLayer,
	type CompositionPictureEffectWindow,
	type PictureEffectCover,
	type PictureEffectExpr,
	type PictureEffectTrees,
} from "@narriflow/composition-plan";
import type { FrameRate } from "@narriflow/validators";

/**
 * The picture-effects stage (decisions.md D2-D4, D10; measured recipes in `.scratch/opus-transitions/ffmpeg-probe.md`).
 *
 * Every expression is printed from the effect module's trees with `printFfmpegExpression`, the same trees the Studio
 * preview evaluates; this file only decides which filter carries which tree. Nothing here runs outside a window:
 * each filter is `enable`d on its window (or sits in a trim/process/concat segment) and the cover sources hold
 * frames only for their window. A layer's stage opens with `fps=F`, the render's output rate, so frame `k` has
 * `t = k / F` even after cuts; `perspective` has no `t`, so it reads `(in - 1) / F`.
 */

export type PictureEffectLayer = CompositionPictureEffectsVisualLayer | CompositionPictureCoversVisualLayer;

const TICK_EPSILON = 1e-6;
const INVALID = "invalid_clip_composition_picture_effects";

const isRest = (tree: PictureEffectExpr, value: number): boolean => tree.op === "const" && tree.value === value;

/** A decimal that never uses exponent notation; negatives are parenthesised so it composes into any expression. */
function num(value: number, digits = 6): string {
	const text = String(Number(value.toFixed(digits)));
	return value < 0 ? `(${text})` : text;
}

/** Progress is a ratio of two times: six decimals would leave p = 0.9999994 on the frame that must be at p = 1. */
const precise = (value: number): string => num(value, 9);

const hexColor = (color: string): string => `0x${color.replace("#", "")}`;

interface PreparedWindow {
	readonly window: CompositionPictureEffectWindow;
	readonly trees: PictureEffectTrees;
	/** Frame snapping, the enable bounds and the D13 end rule, from `packages/composition-plan` (the preview reads the same). */
	readonly timing: NonNullable<ReturnType<typeof pictureEffectWindowTiming>>;
	/** First frame inside the window and the first frame after it: frame k is inside when its centre is in [start, end). */
	readonly firstFrame: number;
	readonly endFrame: number;
}

class Clock {
	readonly num: number;
	readonly den: number;
	constructor(readonly rate: FrameRate) {
		this.num = rate.numerator;
		this.den = rate.denominator;
	}
	get text(): string {
		return this.den === 1 ? `${this.num}` : `${this.num}/${this.den}`;
	}
	/** Seconds of frame `k`. */
	seconds(frame: number): number {
		return (frame * this.den) / this.num;
	}
	/** The half-open window test, on the half-frame between two frames so a one-tick timestamp error cannot flip it. */
	enable(item: PreparedWindow): string {
		return `gte(t,${num(item.timing.enableStartSec)})*lt(t,${num(item.timing.enableEndSec)})`;
	}
}

/**
 * Throws `invalid_clip_composition_picture_effects` when the layer is not what the planner emits: a window outside
 * the layer's active range, `startSec >= endSec`, progress outside 0..1, an effect outside the catalog, a role that
 * contradicts the effect, a pose on the covers layer, or a footage cover on the wrong layer.
 */
export function assertPictureEffectLayer(layer: PictureEffectLayer, canvas: { width: number; height: number }): void {
	const { destination, activeRange, windows } = layer;
	if (
		destination.x !== 0 ||
		destination.y !== 0 ||
		destination.width !== canvas.width ||
		destination.height !== canvas.height ||
		windows.length === 0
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
		const { pose, covers } = definition.trees(window.durationSec);
		const poseIsRest =
			isRest(pose.scaleX, 1) &&
			isRest(pose.scaleY, 1) &&
			isRest(pose.translateX, 0) &&
			isRest(pose.translateY, 0) &&
			isRest(pose.blurFraction, 0);
		const wanted = layer.kind === "picture_effects" ? "above-footage" : "frame-top";
		if (covers.some((cover) => cover.layer !== wanted) || (layer.kind === "picture_covers" && !poseIsRest)) {
			throw new Error(INVALID);
		}
	}
}

function prepare(layer: PictureEffectLayer, clock: Clock, clipEndSec: number): PreparedWindow[] {
	const prepared: PreparedWindow[] = [];
	for (const window of layer.windows) {
		const timing = pictureEffectWindowTiming(window, clock.rate, clipEndSec);
		// A window shorter than a frame has no frame to paint.
		if (!timing) continue;
		prepared.push({
			window,
			trees: pictureEffectDefinition(window.effect).trees(window.durationSec),
			timing,
			firstFrame: timing.firstFrame,
			endFrame: timing.endFrame,
		});
	}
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

const print = (tree: PictureEffectExpr, item: PreparedWindow, time: string): string =>
	printFfmpegExpression(tree, progress(item, time));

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

function perspectiveFilter(item: PreparedWindow, canvas: { width: number; height: number }, clock: Clock): string | null {
	const { scaleX, scaleY } = item.trees.pose;
	if (isRest(scaleX, 1) && isRest(scaleY, 1)) return null;
	const time = `((in-1)*${num(clock.den)}/${num(clock.num)})`;
	const axis = (tree: PictureEffectExpr, size: number, anchor: number) => {
		if (isRest(tree, 1)) return { start: "0", end: `${size}` };
		const scale = print(tree, item, time);
		const start = `(${num(size * anchor)}*(1-1/${scale}))`;
		return { start, end: `(${start}+${size}/${scale})` };
	};
	const x = axis(scaleX, canvas.width, PICTURE_EFFECT_ANCHOR.x);
	const y = axis(scaleY, canvas.height, PICTURE_EFFECT_ANCHOR.y);
	return (
		`perspective=eval=frame:x0='${x.start}':y0='${y.start}':x1='${x.end}':y1='${y.start}'` +
		`:x2='${x.start}':y2='${y.end}':x3='${x.end}':y3='${y.end}':interpolation=linear:enable='${clock.enable(item)}'`
	);
}

function blurFilters(item: PreparedWindow, canvas: { width: number }, clock: Clock, name: string): string[] {
	if (isRest(item.trees.pose.blurFraction, 0)) return [];
	// sendcmd's interval cannot start before 0 (a window at the clip start has its enable bound half a frame before it).
	// Progress is read from the interval's own start, so clamping it keeps p exact.
	const start = Math.max(0, item.timing.enableStartSec);
	const end = item.timing.enableEndSec;
	const time = `(${num(start)}+TI*${num(end - start)})`;
	const sigma = `max(0.01,${canvas.width}*${print(item.trees.pose.blurFraction, item, time)})`;
	return [
		`sendcmd=c='${num(start)}-${num(end)} [expr] gblur@${name} sigma ${sendcmdArgument(sigma)}'`,
		`gblur@${name}=sigma=0.01:steps=1:enable='${clock.enable(item)}'`,
	];
}

/** Where a window's translate shows revealed area, the Mirror edge fill: a strip [flip | picture | flip] cropped by the offset. */
function slideGroup(
	chain: Chain,
	items: readonly PreparedWindow[],
	canvas: { width: number; height: number },
	clock: Clock,
): void {
	if (items.length === 0) return;
	const ordered = [...items].sort((a, b) => a.firstFrame - b.firstFrame);
	type Piece = { start: number; end: number | null; item: PreparedWindow | null };
	const pieces: Piece[] = [];
	let cursor = 0;
	for (const item of ordered) {
		if (item.firstFrame < cursor) throw new Error(INVALID);
		if (item.firstFrame > cursor) pieces.push({ start: cursor, end: item.firstFrame, item: null });
		pieces.push({ start: item.firstFrame, end: item.endFrame, item });
		cursor = item.endFrame;
	}
	pieces.push({ start: cursor, end: null, item: null });
	chain.graph((input, label) => {
		const parts: string[] = [];
		const branches = pieces.map((_, index) => label(`s${index}`));
		parts.push(`${input}split=${pieces.length}${branches.join("")}`);
		const outputs = pieces.map((piece, index) => {
			const trim = [
				...(piece.start > 0 ? [`start_frame=${piece.start}`] : []),
				...(piece.end === null ? [] : [`end_frame=${piece.end}`]),
			].join(":");
			const local = label(`p${index}`);
			const base = `${branches[index]}trim=${trim},setpts=PTS-STARTPTS`;
			if (!piece.item) {
				parts.push(`${base}${local}`);
				return local;
			}
			const { translateX, translateY } = piece.item.trees.pose;
			const horizontal = piece.item.trees.edgeFill?.axis === "x";
			// The local clock restarts at 0 on the first frame of the segment.
			const time = `(t+${num(clock.seconds(piece.item.firstFrame))})`;
			const picture = label(`w${index}`);
			const copy = label(`c${index}`);
			const first = label(`f${index}a`);
			const second = label(`f${index}b`);
			parts.push(`${base},split=2${picture}${copy}`);
			parts.push(`${copy}${horizontal ? "hflip" : "vflip"},split=2${first}${second}`);
			const offset = horizontal
				? `x='${canvas.width}-(${canvas.width}*${print(translateX, piece.item, time)})':y=0`
				: `x=0:y='${canvas.height}-(${canvas.height}*${print(translateY, piece.item, time)})'`;
			parts.push(
				`${first}${picture}${second}${horizontal ? "hstack" : "vstack"}=inputs=3,crop=w=${canvas.width}:h=${canvas.height}:${offset}${local}`,
			);
			return local;
		});
		const joined = label("out");
		// The pieces are contiguous frames of an `fps=F` stream, so concat's timestamps are already on the grid;
		// `fps=F` puts them back on the stage clock's own timebase (concat's is not 1/F) without a float `setpts`.
		parts.push(`${outputs.join("")}concat=n=${pieces.length}:v=1:a=0,fps=${clock.text}${joined}`);
		return { parts, output: joined };
	});
}

function coverGraph(
	chain: Chain,
	cover: PictureEffectCover,
	item: PreparedWindow,
	canvas: { width: number; height: number },
	clock: Clock,
): void {
	const frames = item.endFrame - item.firstFrame;
	// Frames only for the window, on the stage's frame grid: j / F for j < duration * F.
	const duration = num(clock.seconds(frames - 0.5));
	const enable = clock.enable(item);
	const overlayTail = `eof_action=pass:repeatlast=0:shortest=0:enable='${enable}'`;
	const source = (size: string, color: string) =>
		`color=c=${hexColor(color)}:s=${size}:r=${clock.text}:d=${duration},setpts=PTS+${item.firstFrame}`;
	if (cover.kind === "color") {
		// A 2x2 source whose alpha plane follows the printed tree, scaled to the canvas: geq touches 4 pixels a frame.
		const alpha = print(cover.alpha, item, "T");
		chain.graph((input, label) => {
			const layerLabel = label("cover");
			const output = label("out");
			return {
				parts: [
					`${source("2x2", cover.color)},format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='round(255*max(0,min(1,${alpha})))',scale=${canvas.width}:${canvas.height}:flags=neighbor${layerLabel}`,
					`${input}${layerLabel}overlay=${overlayTail}${output}`,
				],
				output,
			};
		});
		return;
	}
	const barHeight = Math.ceil(canvas.height / 2);
	const close = `max(0,min(1,${print(cover.closeFraction, item, "t")}))`;
	chain.graph((input, label) => {
		const top = label("top");
		const bottom = label("bottom");
		const middle = label("mid");
		const output = label("out");
		return {
			parts: [
				`${source(`${canvas.width}x${barHeight}`, cover.color)},split=2${top}${bottom}`,
				`${input}${top}overlay=x=0:y='round(${num(-barHeight)}+${barHeight}*${close})':eval=frame:${overlayTail}${middle}`,
				`${middle}${bottom}overlay=x=0:y='round(${canvas.height}-${barHeight}*${close})':eval=frame:${overlayTail}${output}`,
			],
			output,
		};
	});
}

/**
 * The filter parts of one picture layer, from `source` to `output`. `stageClock` puts `fps=F` first; only the first
 * picture stage of a render needs it, the clock survives the stages between them.
 *
 * `picture_effects`: Animation poses first, then Transition poses, then the covers (D11: the transition outside,
 * the animation inside). `picture_covers`: only covers, each over everything below it.
 */
export function pictureEffectStageParts(input: {
	layer: PictureEffectLayer;
	canvas: { width: number; height: number };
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
	if (input.stageClock) chain.filter(`fps=${clock.text}`);
	const windows = prepare(input.layer, clock, input.clipEndSec);
	const animations = windows.filter((item) => item.window.role === "animation");
	const transitions = windows.filter((item) => item.window.role === "transition");
	if (input.layer.kind === "picture_effects") {
		const name = (item: PreparedWindow) => `${input.prefix}_blur${windows.indexOf(item)}`;
		for (const item of animations) {
			const perspective = perspectiveFilter(item, input.canvas, clock);
			if (perspective) chain.filter(perspective);
			chain.filter(...blurFilters(item, input.canvas, clock, name(item)));
		}
		const slides: PreparedWindow[] = [];
		for (const item of transitions) {
			const { translateX, translateY } = item.trees.pose;
			const axis = item.trees.edgeFill?.axis;
			if ((axis !== "x" && !isRest(translateX, 0)) || (axis !== "y" && !isRest(translateY, 0))) {
				// A translate with nothing to fill the revealed area is not in the catalog.
				throw new Error(INVALID);
			}
			if ((axis === "x" && !isRest(translateX, 0)) || (axis === "y" && !isRest(translateY, 0))) slides.push(item);
			const perspective = perspectiveFilter(item, input.canvas, clock);
			if (perspective) chain.filter(perspective);
		}
		slideGroup(chain, slides, input.canvas, clock);
		for (const item of transitions) chain.filter(...blurFilters(item, input.canvas, clock, name(item)));
	}
	for (const item of [...animations, ...transitions]) {
		for (const cover of item.trees.covers) coverGraph(chain, cover, item, input.canvas, clock);
	}
	return chain.finish(input.output);
}
