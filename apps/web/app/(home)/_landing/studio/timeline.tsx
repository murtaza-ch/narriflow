"use client";

import {
  type KeyboardEvent,
  memo,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { easeOut, type MediaTime, seededRandom, useDemoTime } from "../demo";
import type { CaptionCue } from "../types";
import { Icon, PlayGlyph } from "./icons";
import { formatCaptionTime, formatSeconds, MUSIC_LEN_MS, MUSIC_STEP_MS, TITLE_END_MS, TITLE_START_MS, ZOOMS } from "./model";

/** Room left of 0:00 so the playhead knob is never clipped (the Studio's lead-in). */
const LEAD = 14;
const TAIL = 28;
const BAR_STEP = 3;
const SNAP_PX = 8;

export type TimelineProps = {
  time: MediaTime;
  durationMs: number;
  playing: boolean;
  /** The edited cues: word chips and the source waveform derive from them. */
  cues: readonly CaptionCue[];
  /** `row:word` of a chip that just changed, for a short highlight. */
  flash: string | null;
  title: string | null;
  titleSelected: boolean;
  musicStartMs: number;
  musicSelected: boolean;
  /** The script is dragging the Music Block (shows the drag state and snap guide). */
  musicDragging: boolean;
  pps: number;
  snap: boolean;
  stillSrc: string;
  onSeek(ms: number): void;
  onTogglePlay(): void;
  onZoom(level: number): void;
  onSnap(on: boolean): void;
  onMusicStart(ms: number): void;
  onSelectTitle(): void;
  onSelectMusic(): void;
};

/**
 * The Studio timeline (after `timeline.tsx`): control bar, then a fixed lane rail beside a
 * horizontally scrolling track area with the ruler and the lanes in the product's order:
 * video, Text (only once a text layer exists), captions as word chips, source waveform,
 * Music. The playhead, the played part of each waveform and the follow-scroll are painted
 * straight from the demo clock every frame; React re-renders only when edits change.
 */
export function Timeline(props: TimelineProps) {
  const { time, durationMs, pps, cues, title, musicStartMs, snap, onSeek, onMusicStart } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const waveClipRef = useRef<SVGRectElement>(null);
  const musicClipRef = useRef<SVGRectElement>(null);
  const userUntil = useRef(0);
  const tween = useRef<number>(0);
  const [drag, setDrag] = useState(false);

  const width = Math.round((durationMs / 1000) * pps);
  const xOf = useCallback((ms: number) => (ms / 1000) * pps, [pps]);
  const maxMusicStart = Math.max(0, durationMs - MUSIC_LEN_MS);

  // ── One painter for everything that moves with the clock ──
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const playhead = playheadRef.current;
    if (!scroller || !playhead) return;
    let lastMs = Number.NaN;

    const glide = (to: number) => {
      cancelAnimationFrame(tween.current);
      const from = scroller.scrollLeft;
      const target = Math.max(0, Math.min(to, scroller.scrollWidth - scroller.clientWidth));
      if (Math.abs(target - from) < 1) return;
      const start = performance.now();
      const step = () => {
        const t = Math.min(1, (performance.now() - start) / 420);
        scroller.scrollLeft = from + (target - from) * easeOut(t);
        tween.current = t < 1 ? requestAnimationFrame(step) : 0;
      };
      tween.current = requestAnimationFrame(step);
    };

    const paint = () => {
      const ms = time.now();
      const x = LEAD + (ms / 1000) * pps;
      playhead.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
      waveClipRef.current?.setAttribute("width", ((ms / 1000) * pps).toFixed(2));
      const played = Math.max(0, Math.min(MUSIC_LEN_MS, ms - musicStartMs));
      musicClipRef.current?.setAttribute("width", ((played / 1000) * pps).toFixed(2));

      // Follow: pin the playhead mid-view while it plays; bring it back into view after a seek.
      const previous = lastMs;
      lastMs = ms;
      if (ms === previous || performance.now() < userUntil.current) return;
      const view = scroller.clientWidth;
      const left = scroller.scrollLeft;
      const seeking = !time.running() || Math.abs(ms - previous) > 400 || Number.isNaN(previous);
      if (!seeking) {
        if (tween.current) return;
        if (x > left + view * 0.5 && x < left + view) scroller.scrollLeft = x - view * 0.5;
        else if (x < left) glide(x - view * 0.15);
      } else if (x < left + 24 || x > left + view - 48) {
        glide(x - view * 0.3);
      }
    };
    paint();
    const unsubscribe = time.subscribe(paint);
    return () => {
      unsubscribe();
      cancelAnimationFrame(tween.current);
      tween.current = 0;
    };
  }, [time, pps, musicStartMs]);

  // The visitor's own scrolling wins for a moment over the follow.
  const markUserScroll = useCallback(() => {
    userUntil.current = performance.now() + 2500;
    cancelAnimationFrame(tween.current);
    tween.current = 0;
  }, []);

  // ── Scrub: the ruler for any pointer, the lanes for mouse and pen (touch pans) ──
  const seekAtClientX = useCallback(
    (clientX: number) => {
      const box = contentRef.current?.getBoundingClientRect();
      if (!box) return;
      onSeek(Math.max(0, Math.min(durationMs, ((clientX - box.left - LEAD) / pps) * 1000)));
    },
    [durationMs, pps, onSeek],
  );
  const scrubbing = useRef(false);
  const onScrubDown = (event: ReactPointerEvent<HTMLElement>) => {
    // The ruler and the playhead knob scrub for any pointer; the lanes for mouse and pen (touch pans).
    const onHandle = event.target instanceof Element && event.target.closest(".lp-tl__ruler, .lp-tl__knob") !== null;
    if (event.button !== 0 || (!onHandle && event.pointerType === "touch")) return;
    scrubbing.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    seekAtClientX(event.clientX);
  };
  const onScrubMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (scrubbing.current) seekAtClientX(event.clientX);
  };
  const onScrubUp = () => {
    scrubbing.current = false;
  };

  // ── Music Block: drag with snapping (the Studio's Snap toggle), keyboard, buttons ──
  const snapPoints = useMemo(() => {
    const points = [0, maxMusicStart];
    if (title !== null) points.push(TITLE_START_MS, TITLE_END_MS);
    return points;
  }, [title, maxMusicStart]);
  const snapTo = useCallback(
    (ms: number) => {
      const clamped = Math.max(0, Math.min(maxMusicStart, ms));
      if (!snap) return clamped;
      const threshold = (SNAP_PX / pps) * 1000;
      const near = [...snapPoints, time.now()].find((point) => Math.abs(point - clamped) <= threshold);
      return near === undefined ? clamped : Math.max(0, Math.min(maxMusicStart, near));
    },
    [snap, pps, snapPoints, maxMusicStart, time],
  );
  const dragRef = useRef<{ x: number; startMs: number; moved: boolean } | null>(null);
  const onBlockDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, startMs: musicStartMs, moved: false };
  };
  const onBlockMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag0 = dragRef.current;
    if (!drag0) return;
    const dx = event.clientX - drag0.x;
    if (!drag0.moved && Math.abs(dx) < 3) return;
    if (!drag0.moved) {
      drag0.moved = true;
      setDrag(true);
    }
    onMusicStart(snapTo(drag0.startMs + (dx / pps) * 1000));
  };
  const onBlockUp = () => {
    const drag0 = dragRef.current;
    dragRef.current = null;
    setDrag(false);
    if (drag0 && !drag0.moved) props.onSelectMusic();
  };
  const onBlockKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? MUSIC_STEP_MS * 4 : MUSIC_STEP_MS;
    let next: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = musicStartMs - step;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = musicStartMs + step;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = maxMusicStart;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      props.onSelectMusic();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    onMusicStart(Math.max(0, Math.min(maxMusicStart, next)));
  };

  const dragging = drag || props.musicDragging;
  const guideMs = dragging && snap ? snapPoints.find((point) => Math.abs(point - musicStartMs) < 1 && point > 0) : undefined;

  return (
    <div className="lp-tl">
      <div className="lp-tl__bar">
        <div className="lp-tl__group lp-tl__group--left" />
        <div className="lp-tl__group lp-tl__transport">
          <button type="button" className="lp-tl__icon" aria-label="Back to start" title="Back to start" onClick={() => onSeek(0)}>
            <Icon name="back" size={18} />
          </button>
          <button
            type="button"
            className="lp-tl__play"
            aria-label={props.playing ? "Pause" : "Play"}
            data-studio="play"
            onClick={props.onTogglePlay}
          >
            <PlayGlyph playing={props.playing} />
          </button>
          <button type="button" className="lp-tl__icon" aria-label="Go to end" title="Go to end" onClick={() => onSeek(durationMs)}>
            <Icon name="forward" size={18} />
          </button>
          <TimelineTimecode time={time} durationMs={durationMs} />
        </div>
        <div className="lp-tl__group lp-tl__group--right">
          <button
            type="button"
            className="lp-tl__btn"
            aria-pressed={snap}
            title={snap ? "Turn off snapping" : "Turn on snapping"}
            onClick={() => props.onSnap(!snap)}
          >
            <Icon name="magnet" size={16} />
            <span>Snap</span>
          </button>
          <button
            type="button"
            className="lp-tl__icon"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={pps === ZOOMS[0]}
            onClick={() => props.onZoom(-1)}
          >
            <Icon name="zoomOut" size={17} />
          </button>
          <span className="lp-tl__zoom lp-mono" aria-live="polite">
            {Math.round((pps / ZOOMS[1]) * 100)}%
          </span>
          <button
            type="button"
            className="lp-tl__icon"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={pps === ZOOMS[ZOOMS.length - 1]}
            onClick={() => props.onZoom(1)}
          >
            <Icon name="zoomIn" size={17} />
          </button>
        </div>
      </div>

      <div className="lp-tl__body" data-text={title !== null ? "" : undefined}>
        <div className="lp-tl__rail" aria-hidden="true">
          <span className="lp-tl__rail-ruler" />
          <span className="lp-tl__rail-icon lp-tl__h-video">
            <Icon name="film" size={16} />
          </span>
          <span className="lp-tl__rail-icon lp-tl__h-text">
            <Icon name="text" size={16} />
          </span>
          <span className="lp-tl__rail-icon lp-tl__h-cc">
            <Icon name="cc" size={16} />
          </span>
          <span className="lp-tl__rail-icon lp-tl__h-wave">
            <Icon name="wave" size={16} />
          </span>
          <span className="lp-tl__rail-icon lp-tl__h-music">
            <Icon name="music" size={16} />
          </span>
        </div>

        <div className="lp-tl__scroll" ref={scrollerRef} onWheel={markUserScroll} onTouchStart={markUserScroll}>
          <div
            className="lp-tl__content"
            ref={contentRef}
            style={{ width: LEAD + width + TAIL }}
            onPointerDown={onScrubDown}
            onPointerMove={onScrubMove}
            onPointerUp={onScrubUp}
            onPointerCancel={onScrubUp}
          >
            <TimeRuler durationMs={durationMs} pps={pps} />
            <div className="lp-tl__playhead" ref={playheadRef}>
              <PlayheadKnob time={time} durationMs={durationMs} onSeek={onSeek} />
            </div>

            <div className="lp-tl__lane lp-tl__h-video" style={{ left: LEAD, width }}>
              <div className="lp-tl__film" style={{ backgroundImage: `url(${props.stillSrc})` }} />
            </div>

            <div className="lp-tl__lane lp-tl__h-text lp-tl__lane--text" style={{ left: LEAD, width }}>
              {title !== null ? (
                <button
                  type="button"
                  className="lp-tl__title"
                  data-studio="title-block"
                  aria-pressed={props.titleSelected}
                  aria-label={`Title "${title}", ${(TITLE_START_MS / 1000).toFixed(1)} to ${(TITLE_END_MS / 1000).toFixed(1)} seconds`}
                  style={{ transform: `translateX(${xOf(TITLE_START_MS)}px)`, width: xOf(TITLE_END_MS - TITLE_START_MS) - 2 }}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={props.onSelectTitle}
                >
                  <span className="lp-tl__title-label">
                    <Icon name="heading" size={14} />
                    <span>{title || "Title"}</span>
                  </span>
                </button>
              ) : null}
            </div>

            <div className="lp-tl__lane lp-tl__h-cc" style={{ left: LEAD, width }}>
              <WordChips cues={cues} pps={pps} time={time} flash={props.flash} onSeek={onSeek} />
            </div>

            <div className="lp-tl__lane lp-tl__h-wave" style={{ left: LEAD, width }}>
              <SourceWave cues={cues} durationMs={durationMs} pps={pps} clipRef={waveClipRef} />
            </div>

            <div className="lp-tl__lane lp-tl__h-music" style={{ left: LEAD, width }}>
              <div
                className="lp-tl__music"
                data-studio="music-block"
                data-dragging={dragging ? "" : undefined}
                data-selected={props.musicSelected ? "" : undefined}
                role="slider"
                tabIndex={0}
                aria-label="Music block start"
                aria-valuemin={0}
                aria-valuemax={maxMusicStart / 1000}
                aria-valuenow={Math.round(musicStartMs / 100) / 10}
                aria-valuetext={`Starts at ${formatSeconds(musicStartMs)}`}
                style={{ transform: `translateX(${xOf(musicStartMs).toFixed(2)}px)`, width: xOf(MUSIC_LEN_MS) }}
                onPointerDown={onBlockDown}
                onPointerMove={onBlockMove}
                onPointerUp={onBlockUp}
                onPointerCancel={onBlockUp}
                onKeyDown={onBlockKey}
              >
                <MusicWave pps={pps} clipRef={musicClipRef} />
                <span className="lp-tl__music-label">
                  <Icon name="music" size={14} />
                  Music
                </span>
              </div>
            </div>

            {guideMs !== undefined ? <div className="lp-tl__guide" style={{ transform: `translateX(${LEAD + xOf(guideMs)}px)` }} /> : null}

          </div>
        </div>
      </div>
    </div>
  );
}

function TimelineTimecode({ time, durationMs }: { time: MediaTime; durationMs: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  // Painted from the clock each frame: a centisecond selector would re-render 100 times a second.
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    let shown = "";
    const paint = () => {
      const text = formatCaptionTime(time.now());
      if (text !== shown) node.textContent = shown = text;
    };
    paint();
    return time.subscribe(paint);
  }, [time]);
  return (
    <span className="lp-tl__timecode lp-mono">
      <span className="lp-tl__now" ref={ref}>
        {formatCaptionTime(time.now())}
      </span>
      <span className="lp-tl__dur"> / {formatCaptionTime(durationMs)}</span>
    </span>
  );
}

/** The playhead's head: a named slider with keyboard steps (the drag alternative). */
function PlayheadKnob({ time, durationMs, onSeek }: { time: MediaTime; durationMs: number; onSeek(ms: number): void }) {
  const seconds = useDemoTime(time, (ms) => Math.floor(ms / 1000));
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const now = time.now();
    const step = event.shiftKey ? 2000 : 500;
    let next: number | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = now - step;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") next = now + step;
    else if (event.key === "PageDown") next = now - 5000;
    else if (event.key === "PageUp") next = now + 5000;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = durationMs;
    if (next === null) return;
    event.preventDefault();
    onSeek(Math.max(0, Math.min(durationMs, next)));
  };
  return (
    <div
      className="lp-tl__knob"
      role="slider"
      tabIndex={0}
      aria-label="Playhead"
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      aria-valuenow={seconds}
      aria-valuetext={`${formatSeconds(seconds * 1000)} of ${formatSeconds(durationMs)}`}
      onKeyDown={onKey}
    />
  );
}

/** Ruler with crisp 1 px ticks (integer x + 0.5) and mono labels. */
const TimeRuler = memo(function TimeRuler({ durationMs, pps }: { durationMs: number; pps: number }) {
  const seconds = durationMs / 1000;
  const label = pps >= 100 ? 1 : 2;
  const minor = label / 4;
  const width = Math.round(LEAD + seconds * pps + TAIL);
  const { d, labels } = useMemo(() => {
    let path = "";
    const marks: number[] = [];
    const count = Math.floor(seconds / minor + 1e-6);
    for (let i = 0; i <= count; i++) {
      const t = i * minor;
      const x = Math.round(LEAD + t * pps) + 0.5;
      const major = i % 4 === 0;
      path += `M${x} ${major ? 13 : 18}V24`;
      if (major) marks.push(Math.round(t));
    }
    return { d: path, labels: marks };
  }, [seconds, minor, pps]);
  return (
    <div className="lp-tl__ruler" aria-hidden="true">
      <svg width={width} height={24} className="lp-tl__ticks" shapeRendering="crispEdges" aria-hidden="true">
        <path d={d} stroke="currentColor" strokeWidth={1} fill="none" />
      </svg>
      {labels.map((t) => (
        <span key={t} className="lp-tl__label lp-mono" style={{ transform: `translateX(${Math.round(LEAD + t * pps) + 4}px)` }}>
          {`${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`}
        </span>
      ))}
    </div>
  );
});

/** Captions as one chip per caption (as the Studio's caption lane); the caption under the playhead is lit. Clicking one seeks to it. */
const WordChips = memo(function WordChips({
  cues,
  pps,
  time,
  flash,
  onSeek,
}: {
  cues: readonly CaptionCue[];
  pps: number;
  time: MediaTime;
  flash: string | null;
  onSeek(ms: number): void;
}) {
  const active = useDemoTime(time, (ms) => {
    for (let i = cues.length - 1; i >= 0; i--) {
      const cue = cues[i]!;
      if (cue.startMs <= ms) return ms < cue.endMs + 120 ? i : -1;
    }
    return -1;
  });
  const flashRow = flash ? Number(flash.split(":")[0]) : -1;
  return (
    <div className="lp-tl__chips" aria-hidden="true">
      {cues.map((cue, i) => (
        // biome-ignore lint/a11y/useKeyWithClickEvents: pointer shortcut; the caption rows and the playhead slider are the keyboard path.
        // biome-ignore lint/a11y/noStaticElementInteractions: the lane is a visual duplicate of the caption rows (aria-hidden).
        <div
          key={cue.startMs}
          className="lp-tl__chip"
          data-on={i === active ? "" : undefined}
          data-flash={flashRow === i ? "" : undefined}
          data-studio={`chip-${i}`}
          style={{
            transform: `translateX(${((cue.startMs / 1000) * pps).toFixed(2)}px)`,
            width: Math.max(6, ((cue.endMs - cue.startMs) / 1000) * pps - 3),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onSeek(cue.startMs)}
        >
          {cue.text}
        </div>
      ))}
    </div>
  );
});

/** Speech-shaped bars from the words' timing: loud inside words, near flat in the gaps. */
const SourceWave = memo(function SourceWave({
  cues,
  durationMs,
  pps,
  clipRef,
}: {
  cues: readonly CaptionCue[];
  durationMs: number;
  pps: number;
  clipRef: React.RefObject<SVGRectElement | null>;
}) {
  const height = 32;
  const width = Math.round((durationMs / 1000) * pps);
  const d = useMemo(() => {
    const words = cues.flatMap((cue) => cue.words);
    const random = seededRandom("studio-source");
    let path = "";
    let w = 0;
    for (let x = 1; x < width; x += BAR_STEP) {
      const ms = (x / pps) * 1000;
      while (w < words.length - 1 && words[w]!.endMs < ms) w++;
      const word = words[w];
      const inside = word && ms >= word.startMs && ms <= word.endMs;
      const shape = inside ? Math.sin(((ms - word.startMs) / Math.max(1, word.endMs - word.startMs)) * Math.PI) : 0;
      const level = inside ? 0.28 + 0.72 * (0.45 + random() * 0.55) * (0.5 + shape * 0.5) : 0.05 + random() * 0.05;
      const h = Math.max(2, Math.round(level * (height - 6)));
      path += `M${x} ${(height - h) / 2}v${h}`;
    }
    return path;
  }, [cues, width, pps]);
  return (
    <svg className="lp-tl__wave" width={width} height={height} aria-hidden="true">
      <defs>
        <clipPath id="lp-studio-played">
          <rect ref={clipRef} x={0} y={0} width={0} height={height} />
        </clipPath>
      </defs>
      <path d={d} className="lp-tl__wave-rest" strokeWidth={2} strokeLinecap="round" />
      <path d={d} className="lp-tl__wave-played" strokeWidth={2} strokeLinecap="round" clipPath="url(#lp-studio-played)" />
    </svg>
  );
});

/** The music track's bars inside its block: they travel with the block. */
const MusicWave = memo(function MusicWave({ pps, clipRef }: { pps: number; clipRef: React.RefObject<SVGRectElement | null> }) {
  const height = 32;
  const width = Math.round((MUSIC_LEN_MS / 1000) * pps);
  const d = useMemo(() => {
    const random = seededRandom("studio-music");
    let path = "";
    for (let x = 2, i = 0; x < width - 1; x += BAR_STEP, i++) {
      const beat = i % 8 === 0 ? 0.25 : 0;
      const level = 0.3 + 0.38 * Math.abs(Math.sin(i * 0.37)) + random() * 0.18 + beat;
      const h = Math.max(2, Math.round(Math.min(1, level) * (height - 10)));
      path += `M${x} ${(height - h) / 2 + 2}v${h}`;
    }
    return path;
  }, [width]);
  return (
    <svg className="lp-tl__mwave" width={width} height={height} aria-hidden="true">
      <defs>
        <clipPath id="lp-studio-music-played">
          <rect ref={clipRef} x={0} y={0} width={0} height={height} />
        </clipPath>
      </defs>
      <path d={d} className="lp-tl__mwave-rest" strokeWidth={2} strokeLinecap="round" />
      <path d={d} className="lp-tl__mwave-played" strokeWidth={2} strokeLinecap="round" clipPath="url(#lp-studio-music-played)" />
    </svg>
  );
});
