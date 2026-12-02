/**
 * The ring's geometry (measured from melius.com, `.scratch/landing-v6/research/melius-hero-spec.md`). Pure functions:
 * the hero measures its text once per resize, `solveLayout` fits the ring around it, and the frame loop calls
 * `depthScale` and friends with no layout reads.
 */

/** Idle angular speed, radians per 16 ms (one revolution in about 46 s). */
export const IDLE_SPEED = 0.0022;
/** Under this width the hero uses the phone rules. */
export const PHONE_MAX = 699;

export type Rect = { x: number; y: number; w: number; h: number };
export type CardKind = "source" | "clip";

/** A text range measured at text scale 1, relative to the text block's centre. */
export type TextRange = { dx: number; dy: number; w: number; h: number };

export type RingLayout = {
  width: number;
  height: number;
  phone: boolean;
  count: number;
  /** Orbit origin (hero coordinates). */
  ox: number;
  oy: number;
  radiusX: number;
  /** Radius the depth (perspective) scale uses: the horizontal radius up to 700 px. Wider screens spread the ring
   *  further but keep the 1920 perspective, so cards do not grow or bunch together on 2K screens. */
  depthRadius: number;
  radiusFront: number;
  radiusBack: number;
  /** Card width before the depth scale. */
  base: number;
  /** Depth scale at the front centre: cards are laid out at this size so the front ones draw 1:1. */
  frontScale: number;
  /** 1 up to 1600 px wide, then up to 1.2 at 1920 (the page's larger type on wide screens). */
  k: number;
  textScale: number;
  /** Vertical offset of the text block from the origin (phone only). */
  textShift: number;
  /** The text ranges in hero coordinates, unpadded. */
  rects: Rect[];
  safeTop: number;
  safeBottom: number;
};

export function depthScale(radiusX: number, c: number): number {
  return (0.72 * 1400) / (1400 - 0.9 * radiusX * c);
}

export function labelOpacity(c: number): number {
  return Math.min(1, Math.max(0, (c + 0.05) / 0.35));
}

/** Card size before the depth scale: portraits are capped at 1:1.4 (9:16 footage is cropped), 16:9 is 1.5 bases wide. */
export function cardSize(kind: CardKind, base: number): { w: number; h: number } {
  return kind === "source" ? { w: base * 1.5, h: base * 0.84375 } : { w: base, h: base * 1.4 };
}

/** Label sits this far above the card, before scale. */
export function labelGap(k: number): number {
  return 20 * k;
}

export function cubicInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

const SAMPLES = 241;
const KINDS: readonly CardKind[] = ["clip", "source"];

type Fit = {
  width: number;
  height: number;
  ox: number;
  oy: number;
  radiusX: number;
  depthRadius: number;
  base: number;
  k: number;
  rects: Rect[];
  padX: number;
  padY: number;
  safeTop: number;
  safeBottom: number;
};

/** Whether every card on one half of the ring (front: c > 0) clears the text and the safe limits at vertical radius `r`. */
function halfClear(fit: Fit, r: number, front: boolean): boolean {
  const padded = fit.rects.map((rect) => ({ x: rect.x - fit.padX, y: rect.y - fit.padY, w: rect.w + 2 * fit.padX, h: rect.h + 2 * fit.padY }));
  for (let i = 0; i < SAMPLES; i++) {
    const theta = (i / SAMPLES) * Math.PI * 2;
    const c = Math.cos(theta);
    if (front ? c <= 0 : c > 0) continue;
    const s = depthScale(fit.depthRadius, c);
    const x = fit.ox + fit.radiusX * Math.sin(theta);
    const y = fit.oy + c * r;
    const label = labelOpacity(c) > 0 ? labelGap(fit.k) * s : 0;
    for (const kind of KINDS) {
      const size = cardSize(kind, fit.base);
      const w = size.w * s;
      const h = size.h * s;
      const box = { x: x - w / 2, y: y - h / 2 - label, w, h: h + label };
      if (box.x + box.w < 0 || box.x > fit.width) continue;
      if (box.y < fit.safeTop || box.y + box.h > fit.safeBottom) return false;
      for (const rect of padded) if (overlaps(box, rect)) return false;
    }
  }
  return true;
}

/** The feasible radius nearest `target`, searched in 3 px steps; null if none. */
function nearestRadius(fit: Fit, target: number, front: boolean, min: number, max: number): number | null {
  for (let step = 0; step < 200; step++) {
    for (const sign of step === 0 ? [1] : [1, -1]) {
      const r = target + sign * step * 3;
      if (r < min || r > max) continue;
      if (halfClear(fit, r, front)) return r;
    }
  }
  return null;
}

export type SolveInput = {
  width: number;
  height: number;
  /** Bottom of the fixed nav, px. */
  navBottom: number;
  /** The text ranges (headline with its widest word, supporting text, link field). */
  ranges: readonly TextRange[];
  cardCount: { desktop: number; phone: number };
};

/**
 * Fits the ring around the text: tries base card widths in 4 px steps (then smaller text in 0.04 steps), and on each
 * the front and back vertical radii nearest the measured proportions that keep every card and front label clear of the
 * text (padded 16/18 px, phone 0/8 px) and inside the safe limits.
 */
export function solveLayout({ width, height, navBottom, ranges, cardCount }: SolveInput): RingLayout {
  const phone = width <= PHONE_MAX;
  const k = phone ? 1 : Math.min(1.2, Math.max(1, width / 1600));
  const safeTop = navBottom + 20;
  const safeBottom = phone ? height - 16 : height - 24;
  const ox = width / 2;
  const oy = phone ? safeTop + (safeBottom - safeTop) * 0.47 : (safeTop + safeBottom) / 2;
  // Measured melius values up to 1920 (700 px, 36.5% of 1920); wider screens keep that 36.5% so the ring does not
  // shrink to the middle of a 2K screen.
  const radiusX = phone ? Math.min(1.05 * width, 480) : width > 1920 ? (700 * width) / 1920 : Math.min(0.44 * width, 700);
  const depthRadius = Math.min(radiusX, 700);
  const count = phone ? cardCount.phone : cardCount.desktop;
  const padX = phone ? 0 : 16;
  const padY = phone ? 8 : 18;
  const startBase = phone ? Math.min(164, 0.44 * width) : Math.min(172, Math.max(96, 0.2 * (height - 96)));
  const startScale = phone ? 0.8 : 1;
  const shifts = phone ? [-18, -15, -12, -9, -6, -3, 0] : [0];

  const place = (textScale: number, shift: number): Rect[] =>
    ranges.map((range) => ({
      x: ox + range.dx * textScale - (range.w * textScale) / 2,
      y: oy + shift + range.dy * textScale - (range.h * textScale) / 2,
      w: range.w * textScale,
      h: range.h * textScale,
    }));

  let last: RingLayout | null = null;
  for (let textScale = startScale; textScale >= 0.6 - 1e-6; textScale -= 0.04) {
    for (let base = startBase; base >= 84; base -= 4) {
      for (const shift of shifts) {
        const rects = place(textScale, shift);
        const fit: Fit = { width, height, ox, oy, radiusX, depthRadius, base, k, rects, padX, padY, safeTop, safeBottom };
        const frontTarget = phone ? 0.318 * height : 0.31 * height;
        const radiusFront = nearestRadius(fit, frontTarget, true, 0.12 * height, 0.5 * height);
        if (radiusFront === null) continue;
        const backTarget = phone ? 0.2986 * height : radiusFront - 45;
        const radiusBack = nearestRadius(fit, backTarget, false, 0.12 * height, 0.5 * height);
        if (radiusBack === null) continue;
        return {
          width,
          height,
          phone,
          count,
          ox,
          oy,
          radiusX,
          depthRadius,
          radiusFront,
          radiusBack,
          base,
          frontScale: depthScale(depthRadius, 1),
          k,
          textScale,
          textShift: shift,
          rects,
          safeTop,
          safeBottom,
        };
      }
    }
    last = {
      width,
      height,
      phone,
      count,
      ox,
      oy,
      radiusX,
      depthRadius,
      radiusFront: 0.31 * height,
      radiusBack: 0.31 * height - 45,
      base: 84,
      frontScale: depthScale(depthRadius, 1),
      k,
      textScale: Math.max(0.6, textScale),
      textShift: shifts[0] ?? 0,
      rects: place(Math.max(0.6, textScale), shifts[0] ?? 0),
      safeTop,
      safeBottom,
    };
  }
  // Nothing fits (a very short window): the smallest cards and text, at the measured proportions.
  return last as RingLayout;
}

/**
 * How far a hovered card may grow (×1.3 front, ×1.7 rear) before it leaves the window or slides under the text.
 * `w`/`h` are its drawn size at depth scale `s`, centred at (`x`, `y`).
 */
export function hoverLimit(layout: RingLayout, x: number, y: number, w: number, h: number, label: number, front: boolean): number {
  const cap = front ? 1.3 : 1.7;
  for (let m = cap; m > 1; m -= 0.02) {
    const cw = w * m;
    const ch = h * m;
    const box = { x: x - cw / 2, y: y - ch / 2 - label, w: cw, h: ch + label };
    if (box.x < 8 || box.x + box.w > layout.width - 8 || box.y < layout.safeTop - 12 || box.y + box.h > layout.height - 8) continue;
    let clear = true;
    for (const rect of layout.rects) {
      if (overlaps(box, { x: rect.x - 8, y: rect.y - 8, w: rect.w + 16, h: rect.h + 16 })) {
        clear = false;
        break;
      }
    }
    if (clear) return m;
  }
  return 1;
}
