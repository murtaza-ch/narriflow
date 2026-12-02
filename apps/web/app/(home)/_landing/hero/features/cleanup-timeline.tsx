"use client";

import { type KeyboardEvent, memo, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CLEAN_CHIPS, CLEAN_SCENES, CLEAN_TOTAL, CLEAN_WORDS, editedAt, SILENCES, type Squeeze } from "./cleanup-data";
import { Icon } from "./icons";
import type { PlayClock } from "./play-clock";
import { transportTime } from "./scene-kit";

/* The Studio timeline's geometry (timeline.tsx), at landing scale. */
export const CONTROL_H = 48;
const RULER_H = 24;
const TRACK_H = 60;
const CHIPS_H = 30;
const WAVE_H = 34;
const LANE_GAP = 6;
const GUTTER = 44;
const RIGHT_PAD = 20;
const VIDEO_TOP = RULER_H;
const CHIPS_TOP = VIDEO_TOP + TRACK_H + LANE_GAP;
const WAVE_TOP = CHIPS_TOP + CHIPS_H + LANE_GAP;
export const TRACKS_H = WAVE_TOP + WAVE_H + 8;

export type BlockFace = { poster: string };

export type CleanTimelineProps = {
  squeeze: Squeeze;
  /** Filler strike-through, 0 → 1, before the fillers collapse. */
  strike: number;
  clock: PlayClock;
  /** Source time → edited seconds at the current squeeze, for the transport and playhead. */
  faces: readonly BlockFace[];
  blockRefs: RefObject<(HTMLDivElement | null)[]>;
  /** Blocks are drawn (false while the wall's clips are still travelling into their places). */
  blocksShown: boolean;
  onSeekEdited(editedSec: number, scrub: boolean): void;
  onTogglePlay(): void;
};

/**
 * The Studio's timeline, copied: control bar (Hide timeline, split, delete; transport with its timecode; Snap and
 * speed), lane rail, ruler, the video track's scene blocks with their first words and lengths, pause markers in the
 * gaps, the caption lane and the waveform. Everything is positioned by `editedAt`, so a cut closes as its squeeze
 * animates and everything right of it slides left.
 */
export const CleanTimeline = memo(function CleanTimeline({ squeeze, strike, clock, faces, blockRefs, blocksShown, onSeekEdited, onTogglePlay }: CleanTimelineProps) {
  const tracksRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLButtonElement>(null);
  const currentRef = useRef<HTMLSpanElement>(null);
  const chipRefs = useRef<(HTMLDivElement | null)[]>([]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [running, setRunning] = useState(clock.running());
  const squeezeRef = useRef(squeeze);
  squeezeRef.current = squeeze;

  useLayoutEffect(() => {
    const node = tracksRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    observer.observe(node);
    setWidth(node.clientWidth);
    return () => observer.disconnect();
  }, []);

  const pps = Math.max(1, (width - GUTTER - RIGHT_PAD) / CLEAN_TOTAL);
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  const x = (t: number) => GUTTER + editedAt(t, squeeze) * pps;
  const total = editedAt(CLEAN_TOTAL, squeeze);

  // Playhead, current time and the active caption chip follow the clock without re-rendering.
  useEffect(() => {
    let activeChip = -1;
    const paint = () => {
      const t = clock.get() / 1000;
      const edited = editedAt(t, squeezeRef.current);
      const head = playheadRef.current;
      if (head) {
        head.style.transform = `translate3d(${(GUTTER + edited * ppsRef.current).toFixed(2)}px,0,0)`;
        head.setAttribute("aria-valuenow", edited.toFixed(2));
        head.setAttribute("aria-valuetext", transportTime(edited));
      }
      if (currentRef.current) currentRef.current.textContent = transportTime(edited);
      const next = CLEAN_CHIPS.findIndex((chip) => t >= chip.start && t < chip.end);
      if (next !== activeChip) {
        chipRefs.current[activeChip]?.removeAttribute("data-active");
        chipRefs.current[next]?.setAttribute("data-active", "");
        activeChip = next;
      }
      setRunning(clock.running());
    };
    paint();
    return clock.subscribe(paint);
  }, [clock]);

  // Squeeze or width changed: repaint the playhead at once.
  useEffect(() => {
    const head = playheadRef.current;
    if (head) head.style.transform = `translate3d(${(GUTTER + editedAt(clock.get() / 1000, squeeze) * pps).toFixed(2)}px,0,0)`;
  }, [squeeze, pps, clock]);

  // The waveform: rounded bars, flat through the silences.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(WAVE_H * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, WAVE_H);
    ctx.fillStyle = getComputedStyle(canvas).color;
    const step = 3 / pps;
    const mid = WAVE_H / 2;
    for (let i = 0, t = 0; t < CLEAN_TOTAL; i++, t = i * step) {
      const sample = WAVE[Math.min(WAVE.length - 1, Math.floor((t / CLEAN_TOTAL) * WAVE.length))] ?? 0;
      const fade = inFiller(t) ? 1 - squeeze.fillers : inSilence(t) ? 1 - squeeze.silences : 1;
      if (fade <= 0.01) continue;
      const h = Math.max(1.5, sample * (WAVE_H - 6));
      ctx.globalAlpha = fade;
      const bx = GUTTER + editedAt(t, squeeze) * pps;
      ctx.beginPath();
      ctx.roundRect(bx, mid - h / 2, 2, h, 1);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }, [width, pps, squeeze]);

  // Scrubbing: pointer on the ruler, the tracks or the playhead.
  const scrubbing = useRef(false);
  const seekFromPointer = (event: PointerEvent<HTMLElement>, scrub: boolean) => {
    const box = tracksRef.current?.getBoundingClientRect();
    if (!box) return;
    const edited = Math.min(total, Math.max(0, (event.clientX - box.left - GUTTER) / pps));
    onSeekEdited(edited, scrub);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    // No compatibility mousedown: focus stays on the playhead, not the page.
    event.preventDefault();
    scrubbing.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekFromPointer(event, true);
    playheadRef.current?.focus({ preventScroll: true });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) seekFromPointer(event, true);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!scrubbing.current) return;
    scrubbing.current = false;
    seekFromPointer(event, false);
  };
  const onHeadKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const edited = editedAt(clock.get() / 1000, squeeze);
    const moves: Record<string, number> = { ArrowRight: 0.5, ArrowLeft: -0.5, ArrowUp: 0.5, ArrowDown: -0.5, PageUp: 2, PageDown: -2 };
    let next: number | null = null;
    if (event.key in moves) next = edited + (moves[event.key] ?? 0) * (event.shiftKey ? 4 : 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = total - 0.01;
    else if (event.key === " " || event.key === "k") {
      event.preventDefault();
      onTogglePlay();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    onSeekEdited(Math.min(total - 0.01, Math.max(0, next)), false);
  };

  const ticks: number[] = [];
  for (let s = 0; s <= Math.floor(CLEAN_TOTAL); s++) ticks.push(s);

  return (
    <div className="hct">
      <div className="hct__bar">
        <div className="hct__side">
            <span className="hct__group">
              <span className="hct__btn hct__btn--label">
                <Icon name="panelClose" size={18} />
                Hide timeline
              </span>
              <span className="hct__btn">
                <Icon name="scissors" size={18} />
              </span>
              <span className="hct__btn">
                <Icon name="trash" size={18} />
              </span>
              <span className="hct__btn">
                <Icon name="audioLines" size={18} />
              </span>
            </span>
          </div>
        <div className="hct__transport">
          <button type="button" className="hct__btn" aria-label="Back to start" onClick={() => onSeekEdited(0, false)}>
            <Icon name="skipBack" size={18} />
          </button>
          <button type="button" className="hct__play" aria-label={running ? "Pause" : "Play"} onClick={onTogglePlay}>
            <Icon name={running ? "pause" : "play"} size={20} />
          </button>
          <button type="button" className="hct__btn" aria-label="Go to end" onClick={() => onSeekEdited(total - 0.01, false)}>
            <Icon name="skipForward" size={18} />
          </button>
          <span className="hct__time">
            <span ref={currentRef}>00:00.00</span>
            <span className="hct__slash"> / </span>
            <span className="hct__total">{transportTime(total)}</span>
          </span>
        </div>
        <div className="hct__side hct__side--end">
            <span className="hct__group">
              <span className="hct__btn hct__btn--label" data-on="">
                <Icon name="magnet" size={17} />
                Snap
              </span>
              <span className="hct__btn hct__btn--label">1x</span>
            </span>
          </div>
      </div>
      <div className="hct__body">
        <div className="hct__rail" aria-hidden="true">
          <span style={{ top: VIDEO_TOP, height: TRACK_H }}>
            <Icon name="film" size={15} />
          </span>
          <span style={{ top: CHIPS_TOP, height: CHIPS_H }}>
            <Icon name="captions" size={15} />
          </span>
          <span style={{ top: WAVE_TOP, height: WAVE_H }}>
            <Icon name="audioLines" size={15} />
          </span>
        </div>
        <div
          ref={tracksRef}
          className="hct__tracks"
          style={{ height: TRACKS_H }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className="hct__ruler" style={{ height: RULER_H }} aria-hidden="true">
            {ticks.map((s) => {
              const major = s % 5 === 0;
              return (
                <span key={s} className="hct__tick" data-major={major ? "" : undefined} style={{ left: GUTTER + s * pps }} />
              );
            })}
          </div>

          {/* Video track: the scene blocks, and a pause marker in each silence. */}
          <div className="hct__lane" style={{ top: VIDEO_TOP, height: TRACK_H }}>
            {SILENCES.map((cut) => {
              const left = x(cut.start);
              const w = x(cut.end) - left;
              return <span key={cut.start} className="hct__pause" style={{ left: left + 2, width: Math.max(0, w - 4), opacity: 1 - squeeze.silences }} aria-hidden="true" />;
            })}
            {CLEAN_SCENES.map((scene, index) => {
              const left = x(scene.start);
              const w = x(scene.end) - left;
              const face = faces[index];
              return (
                <div
                  key={scene.start}
                  ref={(node) => {
                    blockRefs.current[index] = node;
                  }}
                  className="hct__block"
                  data-shown={blocksShown ? "" : undefined}
                  style={{ left, width: Math.max(4, w - 2) }}
                >
                  <span className="hct__strip" style={face ? { backgroundImage: `url(${face.poster})` } : undefined} />
                </div>
              );
            })}
          </div>

          {/* Caption lane: phrase chips; filler chips strike through, then close. */}
          <div className="hct__lane" style={{ top: CHIPS_TOP, height: CHIPS_H }}>
            {CLEAN_CHIPS.map((chip, index) => {
              const left = x(chip.start);
              const w = x(chip.end) - left;
              return (
                <div
                  key={chip.start}
                  ref={(node) => {
                    chipRefs.current[index] = node;
                  }}
                  className="hct__chip"
                  data-filler={chip.filler ? "" : undefined}
                  style={{ left, width: Math.max(0, w - 2), opacity: chip.filler ? 1 - squeeze.fillers * 0.6 : 1 }}
                >
                  <span className="hct__chip-text">{chip.text}</span>
                  {chip.filler ? <span className="hct__strike" style={{ transform: `scaleX(${strike})` }} /> : null}
                </div>
              );
            })}
          </div>

          <canvas ref={canvasRef} className="hct__wave" style={{ top: WAVE_TOP, height: WAVE_H }} />

          <button
            ref={playheadRef}
            type="button"
            className="hct__head"
            role="slider"
            aria-label="Playhead"
            aria-valuenow={0}
            aria-valuemin={0}
            aria-valuemax={Number(total.toFixed(2))}
            onKeyDown={onHeadKey}
          >
            <span className="hct__grip" />
          </button>
        </div>
      </div>
    </div>
  );
});

/* ---------- The waveform's sample data (deterministic) ---------- */

function inSilence(t: number) {
  return SILENCES.some((cut) => t >= cut.start && t < cut.end);
}

function inFiller(t: number) {
  return CLEAN_CHIPS.some((chip) => chip.filler && t >= chip.start && t < chip.end);
}

function seeded(i: number) {
  const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/** Loudness per 1/60 s: speech envelopes per word, a near-flat floor between words and in the silences. */
const WAVE: readonly number[] = (() => {
  const n = CLEAN_TOTAL * 60;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / 60;
    const word = CLEAN_WORDS.find((w) => t >= w.start && t < w.end);
    if (inSilence(t)) out.push(0.025 + seeded(i) * 0.02);
    else if (word) {
      const p = (t - word.start) / Math.max(0.05, word.end - word.start);
      const envelope = Math.sin(Math.PI * p) ** 0.6;
      out.push(Math.min(1, envelope * (0.42 + seeded(i) * 0.58) * (word.filler ? 0.8 : 1)));
    } else out.push(0.06 + seeded(i) * 0.08);
  }
  return out;
})();
