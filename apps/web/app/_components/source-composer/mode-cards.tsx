"use client";

import type { GenerationMode } from "@narriflow/validators";
import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import styles from "./source-composer.module.css";

export type ComposerTone = "landing" | "home" | "app";

const MODES: { value: GenerationMode; title: string; detail: string }[] = [
  { value: "clip", title: "AI clips", detail: "The best moments as short clips" },
  { value: "caption_only", title: "Captions only", detail: "The whole video, captioned" },
];

/**
 * The pictures play clean copies of two landing gallery shots (same footage, window and crop as
 * `gallery-tiles.ts`, with no burned-in caption), so the cards draw their own simple captions:
 * headwrap-lounge is pexels-7450039 from 10.167 s, fashion-vlog is pexels-6599130 from 13.167 s,
 * each a 3.5 s loop with the gallery's dissolve over its seam, encoded from the 4K source with
 * light compression (headwrap-lounge 960×540 CRF 22, fashion-vlog 640×360 CRF 24) so the cards stay sharp.
 */
const LOOPS = "/landing/v6/composer";
const CLIPPED = "headwrap-lounge";
const CAPTIONED = "fashion-vlog";

/**
 * One frame of a card's picture. It shows its still until the card is chosen, then plays on a loop;
 * it never plays for someone who asked for reduced motion, and loads nothing until it first plays.
 */
function FrameLoop({ clip, playing }: { clip: string; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (playing && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [playing]);
  return (
    <video
      ref={ref}
      src={`${LOOPS}/${clip}.mp4`}
      poster={`${LOOPS}/${clip}.webp`}
      muted
      loop
      playsInline
      preload="none"
      disablePictureInPicture
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}

const REEL_SECONDS = 4.8;

const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
const step = (t: number, from: number, to: number) => easeInOut(Math.min(1, Math.max(0, (t - from) / (to - from))));

/**
 * Where the AI clips loop is at `t` (0 to 1 through the loop): `cut` runs from 0 (the whole
 * landscape frame) to 1 (three clips); `caption` is the middle clip's caption opacity.
 */
export function reelAt(t: number): { cut: number; caption: number } {
  const cut = t < 0.84 ? step(t, 0.3, 0.54) : 1 - step(t, 0.84, 0.96);
  const caption = t < 0.8 ? step(t, 0.54, 0.6) : 1 - step(t, 0.8, 0.86);
  return { cut, caption };
}

/**
 * Draws one frame of the reel into a `width` × `height` box: three rounded windows on the same
 * picture. Whole (cut 0), they abut with square inner corners and read as one 16:9 frame; as the
 * cut opens they narrow, grow to full height and round their inner corners.
 */
function drawReel(
  context: CanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceSize: { width: number; height: number },
  width: number,
  height: number,
  cut: number,
) {
  const radius = height * 0.105;
  const inner = radius * cut;
  const h = height * (0.906 + 0.094 * cut);
  const w = width * (1 / 3 + (0.305 - 1 / 3) * cut);
  const y = (height - h) / 2;
  context.clearRect(0, 0, width, height);
  context.save();
  context.beginPath();
  context.roundRect(0, y, w, h, [radius, inner, inner, radius]);
  context.roundRect((width - w) / 2, y, w, h, inner);
  context.roundRect(width - w, y, w, h, [inner, radius, radius, inner]);
  context.clip();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const scale = Math.max(width / sourceSize.width, height / sourceSize.height);
  const drawn = { width: sourceSize.width * scale, height: sourceSize.height * scale };
  context.drawImage(source, (width - drawn.width) / 2, (height - drawn.height) / 2, drawn.width, drawn.height);
  context.restore();
}

/**
 * AI clips: one landscape video is cut into three vertical clips and folds back, a loop on the
 * chosen card. A canvas draws every frame from the one video at the screen's resolution, so the
 * windows move smoothly and the slices can never drift apart. At rest, or with reduced motion,
 * it shows the three clips still.
 */
function ClipReel({ playing }: { playing: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const captionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    const caption = captionRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !video || !caption || !context) return;
    const animate = playing && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const poster = new Image();
    poster.src = `${LOOPS}/${CLIPPED}.webp`;
    let box = { width: 0, height: 0 };
    const measure = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      box = { width: rect.width, height: rect.height };
      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    measure();
    const start = performance.now();
    let frame = 0;
    const paint = (now: number) => {
      const { cut, caption: shown } = animate ? reelAt(((now - start) / 1000 / REEL_SECONDS) % 1) : { cut: 1, caption: 1 };
      caption.style.opacity = String(shown);
      if (video.readyState >= 2) {
        drawReel(context, video, { width: video.videoWidth, height: video.videoHeight }, box.width, box.height, cut);
      } else if (poster.complete && poster.naturalWidth > 0) {
        drawReel(context, poster, { width: poster.naturalWidth, height: poster.naturalHeight }, box.width, box.height, cut);
      }
      if (animate) frame = requestAnimationFrame(paint);
    };
    const repaint = () => {
      if (!animate) paint(performance.now());
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
            measure();
            repaint();
          });
    resize?.observe(canvas);
    poster.addEventListener("load", repaint);
    video.addEventListener("loadeddata", repaint);
    if (animate) video.play().catch(() => {});
    else video.pause();
    frame = requestAnimationFrame(paint);
    return () => {
      cancelAnimationFrame(frame);
      resize?.disconnect();
      poster.removeEventListener("load", repaint);
      video.removeEventListener("loadeddata", repaint);
    };
  }, [playing]);
  return (
    <>
      <i data-reel="">
        <video
          ref={videoRef}
          src={`${LOOPS}/${CLIPPED}.mp4`}
          muted
          loop
          playsInline
          preload="none"
          disablePictureInPicture
          tabIndex={-1}
          aria-hidden="true"
        />
        <canvas ref={canvasRef} />
      </i>
      <b ref={captionRef}>
        so <mark>good</mark>
      </b>
    </>
  );
}

/** Captions only: the video with its caption. AI clips: the reel. */
function Picture({ mode, playing }: { mode: GenerationMode; playing: boolean }) {
  if (mode === "caption_only") {
    return (
      <span className={styles.art} aria-hidden="true">
        <i>
          <FrameLoop clip={CAPTIONED} playing={playing} />
        </i>
        <b>
          the <mark>whole</mark> video
        </b>
      </span>
    );
  }
  return (
    <span className={styles.art} aria-hidden="true">
      <ClipReel playing={playing} />
    </span>
  );
}

/** A Spotlight surface's light follows the pointer (the cards, the field and the cloud pills). */
export function followPointer(event: PointerEvent<HTMLElement>) {
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  card.style.setProperty("--mx", `${event.clientX - rect.left}px`);
  card.style.setProperty("--my", `${event.clientY - rect.top}px`);
}

/**
 * What the import makes: two picture cards, one pressed. `compact` is the row at the top of the upload settings.
 * Arrow keys move between them, as in a radio group.
 */
export function ModeCards({
  value,
  onChange,
  tone,
  compact = false,
  disabled = false,
}: {
  value: GenerationMode;
  onChange: (mode: GenerationMode) => void;
  tone: ComposerTone;
  compact?: boolean;
  disabled?: boolean;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const next = value === "clip" ? "caption_only" : "clip";
    onChange(next);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  }
  return (
    <fieldset className={styles.modes} data-tone={tone} data-compact={compact || undefined} disabled={disabled}>
      <legend className={styles.sr}>What to make</legend>
      {MODES.map((mode) => (
        <button
          key={mode.value}
          type="button"
          className={styles.mode}
          data-mode={mode.value}
          aria-pressed={mode.value === value}
          onClick={() => onChange(mode.value)}
          onKeyDown={onKeyDown}
          onPointerMove={followPointer}
        >
          <Picture mode={mode.value} playing={mode.value === value} />
          <span className={styles.modeText}>
            <span className={styles.modeTitle}>{mode.title}</span>
            {compact ? null : <span className={styles.modeDetail}>{mode.detail}</span>}
          </span>
          <span className={styles.tick} aria-hidden="true">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.5 8.4 7 10.8l4.5-5" pathLength={1} />
            </svg>
          </span>
        </button>
      ))}
    </fieldset>
  );
}
