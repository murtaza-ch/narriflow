"use client";

import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useClockSelection } from "./clock-selection";
import {
  type CompiledPictureEffects,
  type PictureEffectsState,
  type PreviewCover,
  type PreviewPose,
  pictureAtRest,
  pictureEffectsStateAt,
} from "./picture-effects-preview";
import { PREVIEW_Z } from "./preview-stacking";

/**
 * Paints the plan's picture effects over the Studio preview (decisions.md D4, D11, D14.8).
 *
 * The footage (background, tiles, B-roll, the inserted scene) sits in three nested boxes: the viewport clips to the
 * canvas, the outer box (canvas-sized, clipping) carries the Transition pose, the inner box (the same) the Animation pose, as
 * the export applies the animation first and the transition after. Covers are two slots of opacity divs: above the
 * footage (z 26) and over the whole frame (z 60).
 *
 * Blur is one overlay over the stage (`backdrop-filter`, which repeats the picture's edge pixels like the export's gblur).
 * Painting is imperative: the painter subscribes to the display clock and writes styles straight onto the boxes. No
 * React state follows the clock, and no CSS transition or WAAPI runs. Paused, the effect is exactly the frame the
 * export prints; playing, it moves on every display refresh with sub-pixel transforms (decisions.md D18). The only
 * React-visible output is `atRest`, which changes only where a window starts or ends.
 */

/** The display clock (`createDisplayClock`): edited time at display cadence, and whether it is advancing. A clock
 * without `isPlaying` (the hover tiles until P6) is read as paused: progress snaps to the frame grid. */
export interface PainterClock {
  getSnapshot: () => number;
  subscribe: (listener: () => void) => () => void;
  isPlaying?: () => boolean;
}

/** Colour and bar covers that can show at once on one layer: a Transition's cover and an Animation's. */
export const PICTURE_COVER_POOL = 2;

/** Pixels of the canvas box the painter converts fractions to. */
export interface StageSize {
  readonly width: number;
  readonly height: number;
}

export interface PoseStyle {
  readonly transform: string;
  /** `-webkit-box-reflect` value, or "none". */
  readonly reflect: string;
  readonly willChange: string;
}

/** FFmpeg's `round()`: halves go away from zero (`Math.round` sends -25.5 to -25), so opposite bars meet exactly. */
const roundHalfAway = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));

const REST_POSE_STYLE: PoseStyle = { transform: "none", reflect: "none", willChange: "auto" };


/**
 * The CSS of one pose on a canvas-sized box whose `transform-origin` is `50% 40%` (the export's anchor).
 *
 * Scale is about that origin, then translate: the order the export applies them (perspective, then the slide's crop).
 * Translation is sub-pixel: the export's integer crop offsets differ by at most half a pixel, and rounding here made
 * a slide step once per device pixel instead of moving with the display clock.
 * The reflection (Mirror edge fill) belongs to the translated box, so it shows the clipped and zoomed picture, as the
 * export's mirrored strip does. Blur is not here: it is one overlay over the stage (`blurSigmaPx`).
 */
export function poseStyle(pose: PreviewPose | null, size: StageSize, boxReflect: boolean): PoseStyle {
  if (!pose) return REST_POSE_STYLE;
  const parts: string[] = [];
  if (pose.tx !== 0 || pose.ty !== 0) {
    parts.push(`translate(${pose.tx * size.width}px, ${pose.ty * size.height}px)`);
  }
  if (pose.sx !== 1 || pose.sy !== 1) parts.push(`scale(${pose.sx}, ${pose.sy})`);
  return {
    transform: parts.length > 0 ? parts.join(" ") : "none",
    reflect: pose.mirror && boxReflect ? pose.mirror.side : "none",
    willChange: "transform",
  };
}

const BLUR_MIN_PX = 0.01;

/**
 * The Gaussian sigma, in canvas pixels of the final frame, that the blur overlay applies over the stage. The export
 * blurs after scaling (the animation's blur, then the transition's scale, then the transition's blur), and two
 * successive Gaussians add in quadrature, so the animation's sigma is carried through the transition's scale. There is
 * no division by a scale: the overlay sits outside every transformed box and blurs what is already painted.
 */
export function blurSigmaPx(transition: PreviewPose | null, animation: PreviewPose | null, width: number): number {
  const transitionSigma = (transition?.blurFraction ?? 0) * width;
  const carried = transition ? (transition.sx + transition.sy) / 2 : 1;
  const animationSigma = (animation?.blurFraction ?? 0) * width * carried;
  const sigma = Math.hypot(transitionSigma, animationSigma);
  return sigma > BLUR_MIN_PX ? sigma : 0;
}

/** Bars close from the top and bottom: the export's geometry, two fixed-height bars that slide (`ceil(H / 2)` each). */
export function barOffsets(closeFraction: number, height: number): { barHeight: number; top: number; bottom: number } {
  const barHeight = Math.ceil(height / 2);
  const close = Math.max(0, Math.min(1, closeFraction));
  return {
    barHeight,
    top: roundHalfAway(-barHeight + barHeight * close),
    bottom: roundHalfAway(height - barHeight * close),
  };
}

// Chrome and Safari draw `-webkit-box-reflect`; Firefox does not. Without it a slide shows its black edge where the
// export shows the mirrored picture, the one rule the preview cannot match there.
function supportsBoxReflect(): boolean {
  try {
    return typeof CSS !== "undefined" && CSS.supports("-webkit-box-reflect", "right");
  } catch {
    return false;
  }
}

function write(element: HTMLElement, property: string, value: string): void {
  if (element.style.getPropertyValue(property) !== value) element.style.setProperty(property, value);
}

function paintPose(element: HTMLElement | null, pose: PreviewPose | null, size: StageSize, boxReflect: boolean): void {
  if (!element) return;
  const style = poseStyle(pose, size, boxReflect);
  write(element, "transform", style.transform);
  write(element, "-webkit-box-reflect", style.reflect);
  write(element, "will-change", style.willChange);
}

function paintCovers(cells: readonly (HTMLElement | null)[], covers: readonly PreviewCover[], size: StageSize): void {
  cells.forEach((cell, index) => {
    if (!cell) return;
    const cover = covers[index];
    if (!cover) {
      write(cell, "display", "none");
      return;
    }
    write(cell, "display", "block");
    const [color, top, bottom] = [cell.children[0], cell.children[1], cell.children[2]] as HTMLElement[];
    if (!color || !top || !bottom) return;
    if (cover.kind === "color") {
      write(color, "display", "block");
      write(color, "background-color", cover.color);
      write(color, "opacity", String(Math.max(0, Math.min(1, cover.alpha))));
      write(top, "display", "none");
      write(bottom, "display", "none");
      return;
    }
    write(color, "display", "none");
    const { barHeight, top: topY, bottom: bottomY } = barOffsets(cover.closeFraction, size.height);
    for (const [bar, y] of [[top, topY], [bottom, bottomY]] as const) {
      write(bar, "display", "block");
      write(bar, "background-color", cover.color);
      write(bar, "height", `${barHeight}px`);
      write(bar, "transform", `translateY(${y}px)`);
    }
  });
}

interface PainterDom {
  viewport: HTMLElement | null;
  /** The blur overlay inside the viewport, above the footage. */
  blur: HTMLElement | null;
  /** The viewport's size in CSS px, from the ResizeObserver: the tick never reads layout. */
  size: { width: number; height: number };
  /** Paints at the clock's current time with the current windows; null when nothing is subscribed. */
  repaint: (() => void) | null;
  outer: HTMLElement | null;
  inner: HTMLElement | null;
  footageCovers: (HTMLElement | null)[];
  topCovers: (HTMLElement | null)[];
}

export interface PictureEffectPainter {
  readonly dom: PainterDom;
  /** False while a pose moves or blurs the picture: tile selection is suppressed then (D11). */
  readonly atRest: boolean;
}

// Backdrop blur repeats the picture's own edge pixels at the box edge, as the export's gblur does. CSS `blur()` on the
// box (and SVG `feGaussianBlur edgeMode="duplicate"`, which Chrome 158 ignores) samples transparent pixels there and
// darkens a rim over the black canvas. Chrome, Safari 18 and Firefox support it; Safari before 18 reads the prefixed name.
function paintBlur(element: HTMLElement | null, sigma: number): void {
  if (!element) return;
  const value = sigma > 0 ? `blur(${sigma}px)` : "none";
  write(element, "display", sigma > 0 ? "block" : "none");
  write(element, "backdrop-filter", value);
  write(element, "-webkit-backdrop-filter", value);
}

function paintAll(dom: PainterDom, state: PictureEffectsState, boxReflect: boolean): void {
  const size: StageSize = dom.size;
  paintPose(dom.outer, state.transitionPose, size, boxReflect);
  paintPose(dom.inner, state.animationPose, size, boxReflect);
  paintBlur(dom.blur, blurSigmaPx(state.transitionPose, state.animationPose, size.width));
  paintCovers(dom.footageCovers, state.footageCovers, size);
  paintCovers(dom.topCovers, state.topCovers, size);
}

/**
 * Subscribes the painter to the clock. `compiled` is the target's windows (null: no effects, everything at rest).
 * Reduced motion keeps the picture still, as the Studio does for scene motion; covers (colour only) still show.
 */
export function usePictureEffectPainter({
  clock,
  compiled,
  reducedMotion,
}: {
  clock: PainterClock;
  compiled: CompiledPictureEffects | null;
  reducedMotion: boolean;
}): PictureEffectPainter {
  const dom = useRef<PainterDom>({
    viewport: null,
    blur: null,
    size: { width: 0, height: 0 },
    repaint: null,
    outer: null,
    inner: null,
    footageCovers: [],
    topCovers: [],
  }).current;
  const hasEffects = compiled !== null;

  // The stage's size: read once here, then only from ResizeObserver entries, so no clock tick touches layout (reading
  // `offsetWidth` after another subscriber wrote styles would force a synchronous layout every frame). A resize while
  // paused repaints at the current time.
  useLayoutEffect(() => {
    const viewport = dom.viewport;
    if (!hasEffects || !viewport) return;
    dom.size = { width: viewport.offsetWidth, height: viewport.offsetHeight };
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const box = entry.borderBoxSize?.[0];
      dom.size = box ? { width: box.inlineSize, height: box.blockSize } : { width: entry.contentRect.width, height: entry.contentRect.height };
      dom.repaint?.();
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [dom, hasEffects]);

  useLayoutEffect(() => {
    const boxReflect = supportsBoxReflect();
    const paint = () =>
      paintAll(
        dom,
        pictureEffectsStateAt(compiled, clock.getSnapshot(), { reducedMotion, playing: clock.isPlaying?.() ?? false }),
        boxReflect,
      );
    paint();
    if (!compiled) return;
    dom.repaint = paint;
    const unsubscribe = clock.subscribe(paint);
    return () => {
      unsubscribe();
      dom.repaint = null;
      paintAll(dom, pictureEffectsStateAt(null, 0), boxReflect);
    };
  }, [clock, compiled, dom, reducedMotion]);

  const select = useCallback(
    (timeSec: number) =>
      pictureAtRest(pictureEffectsStateAt(compiled, timeSec, { reducedMotion, playing: clock.isPlaying?.() ?? false })),
    [clock, compiled, reducedMotion],
  );
  const atRest = useClockSelection(clock, select);
  return useMemo(() => ({ dom, atRest }), [dom, atRest]);
}

const FILL = { position: "absolute", inset: 0 } as const;

/** The footage's three nested boxes. Everything the picture is made of goes in `children`; nothing else does. */
export function PictureEffectStage({ painter, children }: { painter: PictureEffectPainter; children: ReactNode }) {
  const { dom } = painter;
  return (
    <div
      ref={(element) => {
        dom.viewport = element;
      }}
      style={{ ...FILL, overflow: "hidden", zIndex: PREVIEW_Z.footageStage }}
    >
      <div
        ref={(element) => {
          dom.outer = element;
        }}
        // Clipping the outer box too keeps a zoomed inner picture inside the canvas box, so a slide's reflection mirrors the
        // canvas-sized frame (the export's strip) and the zoomed picture does not spill into the revealed area.
        style={{ ...FILL, overflow: "hidden", transformOrigin: "50% 40%" }}
      >
        <div
          ref={(element) => {
            dom.inner = element;
          }}
          style={{ ...FILL, overflow: "hidden", transformOrigin: "50% 40%" }}
        >
          {children}
        </div>
      </div>
      <div
        aria-hidden="true"
        ref={(element) => {
          dom.blur = element;
        }}
        // Blurs everything the stage has painted, after its transforms; it sits in no transformed box.
        style={{ ...FILL, display: "none", pointerEvents: "none" }}
      />
    </div>
  );
}

const COVER_CELL = { ...FILL, display: "none" } as const;
const COVER_PART = { position: "absolute", left: 0, right: 0, display: "none" } as const;

function CoverSlot({ cells, zIndex }: { cells: (HTMLElement | null)[]; zIndex: number }) {
  return (
    <div aria-hidden="true" style={{ ...FILL, overflow: "hidden", pointerEvents: "none", zIndex }}>
      {Array.from({ length: PICTURE_COVER_POOL }, (_, index) => (
        <div
          // The pool never reorders: a cell is just the n-th cover of the layer.
          key={index}
          ref={(element) => {
            cells[index] = element;
          }}
          style={COVER_CELL}
        >
          <div style={{ ...FILL, display: "none" }} />
          <div style={{ ...COVER_PART, top: 0 }} />
          <div style={{ ...COVER_PART, top: 0 }} />
        </div>
      ))}
    </div>
  );
}

/** The two cover slots: above the footage (z 26) and over the whole frame, below the watermark (z 60). */
export function PictureEffectCovers({ painter, footage, top }: { painter: PictureEffectPainter; footage: boolean; top: boolean }) {
  return (
    <>
      {footage ? <CoverSlot cells={painter.dom.footageCovers} zIndex={PREVIEW_Z.pictureFootageCovers} /> : null}
      {top ? <CoverSlot cells={painter.dom.topCovers} zIndex={PREVIEW_Z.pictureTopCovers} /> : null}
    </>
  );
}
