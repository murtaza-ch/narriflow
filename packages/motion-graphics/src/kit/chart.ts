import { type Clip, type Ease, type Frames, type PathCmd, polygonPath, polylinePath, rectPath, type ShapePiece } from "@narriflow/caption-scene";
import { type ResolvedGraphicField, resolveMotionGraphic } from "@narriflow/validators";
import { type Beat, wipeClip } from "./motion";

/**
 * Chart geometry shared by every chart family (bars, columns, lines, areas): the entered samples,
 * one scale over them with an honest zero baseline, signed bar spans, bars that grow from the
 * baseline, lines and areas revealed through clipped sections, rules for axes and grids, and 1-D
 * label spacing so endpoint labels never collide. Charts draw only the values the creator typed:
 * nothing here invents a sample, a tick value or a total.
 */

// ─── Samples ───────────────────────────────────────────────────────────────

/** The field keys of one chart row: its label and its number. */
export interface ChartSlot {
  readonly label: string;
  readonly value: string;
}

/** One entered row of a chart. */
export interface ChartSample {
  /** The row's slot, 0-based (its place in the family's field table). */
  readonly index: number;
  /** The label as typed, trimmed; may be empty. */
  readonly label: string;
  /** The label to draw: the typed label, or a neutral `#n` when only a value was entered. */
  readonly caption: string;
  /** The number as written (the template default's when the typed text holds no number); "" when unset. */
  readonly text: string;
  /** The number, or null when the value is left blank. */
  readonly value: number | null;
}

const defaultFieldsByTemplate = new Map<string, Readonly<Record<string, ResolvedGraphicField>>>();

/** The resolved default fields of template `templateId` (memoised: every build of a chart reads them). */
function templateDefaultFields(templateId: string): Readonly<Record<string, ResolvedGraphicField>> {
  let fields = defaultFieldsByTemplate.get(templateId);
  if (!fields) {
    fields = resolveMotionGraphic({ templateId, fields: {}, images: {}, fonts: {}, colours: {} })?.fields ?? {};
    defaultFieldsByTemplate.set(templateId, fields);
  }
  return fields;
}

/**
 * The rows of a chart, in slot order. A row whose label and value are both blank collapses (it is
 * left out); a blank value stays unset (`value: null`, the label still drawn); a value with no number
 * in it takes the template's default for that slot (families.md: invalid numbers use resolved
 * defaults). `variant` is the template id, so its defaults are known.
 */
export function chartSamples(input: { readonly fields: Readonly<Record<string, ResolvedGraphicField>>; readonly variant: string }, slots: readonly ChartSlot[]): ChartSample[] {
  const samples: ChartSample[] = [];
  slots.forEach((slot, index) => {
    const label = (input.fields[slot.label]?.text ?? "").trim();
    const field = input.fields[slot.value];
    const typed = (field?.text ?? "").trim();
    if (label === "" && typed === "") return;
    let text = typed;
    let value: number | null = null;
    if (typed !== "") {
      const parsed = field?.number ?? null;
      const fallback = parsed ? null : templateDefaultFields(input.variant)[slot.value];
      const number = parsed ?? fallback?.number ?? null;
      text = parsed ? typed : number ? (fallback?.text ?? "").trim() : "";
      value = number ? number.value : null;
    }
    samples.push({ index, label, caption: label === "" ? `#${index + 1}` : label, text, value });
  });
  return samples;
}

/**
 * A sample's readout: its number as written and the unit; "" when the value is unset. A symbol or
 * one-letter unit sits tight (`7.8s`, `64%`, `32K`); a word unit gets a space (`12 views`, `40 ms`).
 */
export function sampleReadout(sample: ChartSample, unit: string): string {
  if (sample.text === "") return "";
  const trimmed = unit.trim();
  return `${sample.text}${/^\p{L}{2}/u.test(trimmed) ? " " : ""}${trimmed}`;
}

// ─── Scale ─────────────────────────────────────────────────────────────────

/** A linear value axis. Fractions run 0 at `min` to 1 at `max`. */
export interface ChartScale {
  readonly min: number;
  readonly max: number;
  /** Where zero sits, as a fraction clamped into 0..1 (the baseline bars grow from). */
  readonly zero: number;
  /** The fraction of `value` along the axis (not clamped). */
  at(value: number): number;
}

/**
 * One scale over every entered value. With `zero` (the default, for bars and columns) the domain
 * always contains zero, so bar lengths stay proportional and negative values extend the other way;
 * it is null when every value is zero or none is entered (draw empty tracks). Without `zero` (lines)
 * the domain is the values' own range, a single repeated value centred; null when none is entered.
 */
export function chartScale(values: readonly (number | null)[], options: { readonly zero?: boolean } = {}): ChartScale | null {
  const entered = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (entered.length === 0) return null;
  const withZero = options.zero ?? true;
  let min = Math.min(...entered, ...(withZero ? [0] : []));
  let max = Math.max(...entered, ...(withZero ? [0] : []));
  if (max === min) {
    if (withZero) return null;
    const half = Math.max(Math.abs(max), 1);
    min -= half;
    max += half;
  }
  const span = max - min;
  const at = (value: number) => (value - min) / span;
  return { min, max, zero: Math.min(1, Math.max(0, at(0))), at };
}

/** A signed bar's extent as axis fractions: from the zero baseline to the value (`to < from` below zero). */
export function barSpan(scale: ChartScale, value: number): { readonly from: number; readonly to: number } {
  return { from: scale.zero, to: Math.min(1, Math.max(0, scale.at(value))) };
}

/** `fraction` of the way from `a` to `b`, px. */
export const along = (a: number, b: number, fraction: number): number => a + (b - a) * fraction;

/** The indexes of the largest entered value (every tied row), for the one accented "strongest" mark. */
export function strongestIndexes(samples: readonly ChartSample[]): ReadonlySet<number> {
  const values = samples.flatMap((sample) => (sample.value === null ? [] : [sample.value]));
  if (values.length === 0) return new Set();
  const top = Math.max(...values);
  return new Set(samples.filter((sample) => sample.value === top).map((sample) => sample.index));
}

/** A plot rectangle, canvas px. */
export interface PlotBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

/** A sample placed on a line chart: evenly spaced in slot order across the plot, `y` null when unset. */
export interface LinePoint {
  readonly sample: ChartSample;
  readonly x: number;
  readonly y: number | null;
}

/** Line-chart positions of `samples`: x evenly spaced across `plot` (one sample: its centre), y by `scale` (up is larger). */
export function linePoints(samples: readonly ChartSample[], scale: ChartScale | null, plot: PlotBox): LinePoint[] {
  const last = samples.length - 1;
  return samples.map((sample, order) => ({
    sample,
    x: last === 0 ? (plot.x1 + plot.x2) / 2 : along(plot.x1, plot.x2, order / last),
    y: sample.value === null || !scale ? null : along(plot.y2, plot.y1, scale.at(sample.value)),
  }));
}

/** The entered points of a line, in order, as `[x, y]`. */
export const plottedPoints = (points: readonly LinePoint[]): [number, number][] => points.flatMap((point) => (point.y === null ? [] : [[point.x, point.y] as [number, number]]));

// ─── Bars ──────────────────────────────────────────────────────────────────

export interface GrowingBarOptions {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  readonly orientation: "horizontal" | "vertical";
  /** The baseline end and the value end along the bar's axis, canvas px (x for horizontal, y for vertical). */
  readonly base: number;
  readonly end: number;
  /** The bar's centre across its axis and its thickness, px. */
  readonly cross: number;
  readonly thickness: number;
  /** Corner radius of the value end (and of the base end unless `squareBase`). */
  readonly radius: number;
  /** Keep the baseline end square (a bar standing on an axis rule). */
  readonly squareBase?: boolean;
  readonly fill: string;
  /** The bar grows from the baseline to its value over `grow`, and shrinks back over `shrink`. */
  readonly grow: Beat;
  readonly shrink?: Beat | null;
  readonly ease?: Ease;
}

export interface GrowingBar {
  readonly piece: ShapePiece;
  /** The moving value end, canvas px along the axis: a label riding the bar end follows these frames. */
  readonly endFrames: Frames;
}

/**
 * A bar that grows from the baseline to its value. It is ONE opaque shape revealed by a rounded clip
 * whose value edge moves (the clip both reveals and rounds the end, so the leading edge stays round
 * all the way), and it leaves by shrinking back to the baseline: never a translucent fade. A value
 * below zero grows the other way.
 */
export function growingBar(options: GrowingBarOptions): GrowingBar {
  const horizontal = options.orientation === "horizontal";
  const length = options.end - options.base;
  const half = options.thickness / 2;
  const ease = options.ease ?? "outQuint";
  const at = options.fromMs;
  // Local coordinates: the pivot sits on the baseline at the bar's centre line; `a` runs along the bar.
  const fixedEdge = options.squareBase ? -Math.sign(length || 1) * options.radius : 0;
  const moving: Frames = [
    [options.grow.startMs, 0],
    [options.grow.startMs + options.grow.durMs, length, ease],
    ...(options.shrink ? ([[options.shrink.startMs, length], [options.shrink.startMs + options.shrink.durMs, 0, "in"]] as const) : []),
  ];
  const fixed: Frames = [[at, fixedEdge]];
  const [lowA, highA] = length >= 0 ? [fixed, moving] : [moving, fixed];
  const across = (value: number): Frames => [[at, value]];
  const clip: Clip = horizontal
    ? { x1: lowA, x2: highA, y1: across(-half), y2: across(half), radius: options.radius }
    : { x1: across(-half), x2: across(half), y1: lowA, y2: highA, radius: options.radius };
  const a1 = Math.min(0, length);
  const extent = Math.abs(length);
  const path: PathCmd[] = horizontal ? rectPath(a1, -half, extent, options.thickness) : rectPath(-half, a1, options.thickness, extent);
  const pivot = horizontal ? { x: options.base, y: options.cross } : { x: options.cross, y: options.base };
  const piece: ShapePiece = {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: { x: [[at, pivot.x]], y: [[at, pivot.y]] },
    clip,
    path,
    fill: { colour: options.fill },
  };
  return { piece, endFrames: shiftFrames(moving, options.base) };
}

/** `frames` with `offset` added to every value (a label riding a moving edge at a fixed distance). */
export const shiftFrames = (frames: Frames, offset: number): Frames => frames.map(([t, value, ease]) => (ease ? [t, value + offset, ease] : [t, value + offset]));

// ─── Lines, areas, rules ───────────────────────────────────────────────────

export interface RevealedLineOptions {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** Canvas px, left to right. */
  readonly points: readonly (readonly [number, number])[];
  readonly width: number;
  readonly colour: string;
  /** The line draws left to right over `reveal` and wipes away over `conceal`. */
  readonly reveal: Beat;
  readonly conceal?: Beat | null;
  /** `linear` (the default) keeps the drawing point at constant horizontal speed, so nodes can time to it. */
  readonly ease?: Ease;
}

/** The clip box of a stroked polyline: its points plus the stroke's reach. */
function lineBox(points: readonly (readonly [number, number])[], width: number): PlotBox {
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return { x1: Math.min(...xs) - width, y1: Math.min(...ys) - width, x2: Math.max(...xs) + width, y2: Math.max(...ys) + width };
}

const stillAt = (fromMs: number) => ({ x: [[fromMs, 0]] as Frames, y: [[fromMs, 0]] as Frames });

/**
 * A stroked polyline (round caps and joins) drawn left to right by one clip wipe, at rest in canvas
 * px. It stays opaque: it arrives and leaves through its clip.
 */
export function revealedLine(options: RevealedLineOptions): ShapePiece {
  const box = lineBox(options.points, options.width);
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: stillAt(options.fromMs),
    clip: wipeClip(box, "left", options.reveal, options.conceal ?? null, options.ease ?? "linear"),
    path: polylinePath(options.points),
    stroke: { widthPx: options.width, colour: options.colour },
  };
}

/**
 * A polyline drawn section by section: segment `i` (point `i` to point `i + 1`) is its own piece,
 * wiped in over `reveals[i]` (a node can pop between two sections). Every section wipes away over
 * `conceal`.
 */
export function revealedSections(options: Omit<RevealedLineOptions, "reveal" | "id"> & { readonly idPrefix: string; readonly reveals: readonly Beat[] }): ShapePiece[] {
  const sections: ShapePiece[] = [];
  for (let index = 0; index + 1 < options.points.length; index++) {
    const from = options.points[index]!;
    const to = options.points[index + 1]!;
    const reveal = options.reveals[index] ?? options.reveals[options.reveals.length - 1]!;
    sections.push({
      id: `${options.idPrefix}${index}`,
      kind: "shape",
      z: options.z,
      fromMs: options.fromMs,
      toMs: options.toMs,
      track: stillAt(options.fromMs),
      clip: wipeClip(lineBox([from, to], options.width), to[0] >= from[0] ? "left" : "right", reveal, options.conceal ?? null, options.ease ?? "inOut"),
      path: polylinePath([from, to]),
      stroke: { widthPx: options.width, colour: options.colour },
    });
  }
  return sections;
}

/** The closed area between a line (canvas px, left to right) and the horizontal baseline `baseY`. */
export function areaPath(points: readonly (readonly [number, number])[], baseY: number): PathCmd[] {
  if (points.length < 2) return [];
  const first = points[0]!;
  const last = points[points.length - 1]!;
  return polygonPath([[first[0], baseY], ...points, [last[0], baseY]]);
}

/**
 * An opaque filled area under a line, wiped left to right with the line it belongs to (pass the same
 * beats as its `revealedLine`).
 */
export function revealedArea(options: Omit<RevealedLineOptions, "width" | "colour"> & { readonly baseY: number; readonly fill: string }): ShapePiece | null {
  const path = areaPath(options.points, options.baseY);
  if (path.length === 0) return null;
  const xs = options.points.map((point) => point[0]);
  const ys = [...options.points.map((point) => point[1]), options.baseY];
  const box = { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: stillAt(options.fromMs),
    clip: wipeClip(box, "left", options.reveal, options.conceal ?? null, options.ease ?? "linear"),
    path,
    fill: { colour: options.fill },
  };
}

export interface RuleOptions {
  readonly id: string;
  readonly z: number;
  readonly fromMs: number;
  readonly toMs: number;
  /** End points, canvas px. */
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly width: number;
  readonly colour: string;
  /** Opacity frames (a grid fading in and out), or a clip (an axis drawing on). */
  readonly opacity?: Frames;
  readonly clip?: Clip;
}

/** An axis, grid or zero rule: one stroked segment with round caps. */
export function rule(options: RuleOptions): ShapePiece {
  return {
    id: options.id,
    kind: "shape",
    z: options.z,
    fromMs: options.fromMs,
    toMs: options.toMs,
    track: { ...stillAt(options.fromMs), ...(options.opacity ? { o: options.opacity } : {}) },
    ...(options.clip ? { clip: options.clip } : {}),
    path: polylinePath([[options.x1, options.y1], [options.x2, options.y2]]),
    stroke: { widthPx: options.width, colour: options.colour },
  };
}

/** `count` evenly spaced fractions from 0 to 1 inclusive (grid rules across a plot). */
export const gridFractions = (count: number): number[] => (count <= 1 ? [0] : Array.from({ length: count }, (_, index) => index / (count - 1)));

// ─── Label spacing ─────────────────────────────────────────────────────────

/**
 * Centres for labels wanted at `items[i].centre` along one axis, each `size` long, at least `gap`
 * apart and inside `[min, max]` (endpoint labels of several series, a label column beside bars).
 * Labels keep their order; overlapping ones are pushed apart around their wanted positions; when they
 * cannot all fit they are spaced evenly from `min`. Deterministic; returned in input order.
 */
export function spreadLabels(items: readonly { readonly centre: number; readonly size: number }[], options: { readonly min: number; readonly max: number; readonly gap: number }): number[] {
  const order = items.map((item, index) => ({ ...item, index })).sort((a, b) => a.centre - b.centre || a.index - b.index);
  const total = order.reduce((sum, item) => sum + item.size, 0) + options.gap * Math.max(0, order.length - 1);
  const placed: number[] = [];
  if (total >= options.max - options.min) {
    let cursor = options.min;
    for (const item of order) {
      placed.push(cursor + item.size / 2);
      cursor += item.size + options.gap;
    }
  } else {
    // Forward: no overlap and not past `min`; backward: not past `max`; the forward pass again restores the gaps.
    order.forEach((item, at) => {
      const floor = at === 0 ? options.min + item.size / 2 : placed[at - 1]! + order[at - 1]!.size / 2 + options.gap + item.size / 2;
      placed.push(Math.max(item.centre, floor));
    });
    for (let at = order.length - 1; at >= 0; at--) {
      const item = order[at]!;
      const ceiling = at === order.length - 1 ? options.max - item.size / 2 : placed[at + 1]! - order[at + 1]!.size / 2 - options.gap - item.size / 2;
      placed[at] = Math.min(placed[at]!, ceiling);
    }
  }
  const out = new Array<number>(items.length);
  order.forEach((item, at) => {
    out[item.index] = placed[at]!;
  });
  return out;
}
