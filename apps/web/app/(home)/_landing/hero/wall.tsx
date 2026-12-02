"use client";

import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ProductCaptionLazy } from "../caption/lazy";
import { CaptionGuard } from "./caption-guard";
import { Footage } from "./footage";
import { CLIP_LOOP_MS, type HeroClip, SOURCE } from "./hero-data";
import { EASE, gsap } from "./motion";

/** One clip on the wall: its slot element (what moves on reorder) and its data. */
export type WallClip = { el: HTMLElement; clip: HeroClip; index: number };

/**
 * What the Features section and its feature modules get to drive the wall. The
 * five clips stay the same elements for the whole section; features rearrange them.
 */
export type WallController = {
  /** The row element (flex, five slots). */
  root: HTMLElement;
  /** The five clips in timeline order (the order the cut made them). */
  clips: readonly WallClip[];
  /** Current visual order: indices into `clips`, left to right. */
  order(): readonly number[];
  /** Moves the clips into `order` (indices into `clips`). Animated with a FLIP unless `animate` is false. */
  setOrder(order: readonly number[], options?: { animate?: boolean }): void;
  /**
   * Slides the row so the clip `clipIndex` (index into `clips`) sits fully in view, for when a scene has scaled the
   * wall wider than the window. `null` slides back to centre.
   */
  reveal(clipIndex: number | null, options?: { animate?: boolean }): void;
  /** Plays the cut (once per visit, with motion), or shows the finished wall if it may not play. */
  playIntro(): void;
  /** Shows the finished wall: jumps the cut to its end if it is running, skips it if it has not started. */
  finishIntro(): void;
  /**
   * Draws clip `clipIndex`'s caption in `presetId` instead of its own preset (`null`: its own again). Same painter
   * mount and clock, so the words keep going while the look changes.
   */
  setPreset(clipIndex: number, presetId: string | null): void;
  /** Clips a feature has hidden (parked under its own UI): their footage pauses and they leave the tab order. */
  setParked(clipIndices: readonly number[]): void;
};

/** Window margin `reveal` keeps clear, px. */
const REVEAL_MARGIN = 40;

export type WallProps = {
  clips: readonly HeroClip[];
  /** Footage and captions may run (page not paused, motion allowed). */
  playing: boolean;
  onController(controller: WallController | null): void;
  /** The wall has formed: the cut has landed or was skipped. */
  onSettled(): void;
};

type Phase = "source" | "cut" | "done";

const PLAYED_KEY = "lp-hero-cut-played";
const SLICES = 5;
/** Source corner radius before the cut, clip-card radius after. */
const SOURCE_RADIUS = 20;
const CLIP_RADIUS = 16;

/* The cut, in seconds from `playIntro()`. */
const T_SCAN = 0.5;
const SCAN_DUR = 0.8;
const T_SLICE = T_SCAN + SCAN_DUR;
const SLICE_DUR = 0.7;
const SLICE_STAGGER = 0.06;
const WIPE_DELAY = 0.06;
const WIPE_DUR = 0.62;
const COUNT_MS = 700;

function playedThisVisit(): boolean {
  try {
    return window.sessionStorage.getItem(PLAYED_KEY) === "1";
  } catch {
    return false;
  }
}

function markPlayed() {
  try {
    window.sessionStorage.setItem(PLAYED_KEY, "1");
  } catch {
    // Storage blocked: it plays again next load.
  }
}

/** Draws `media` to cover a `w`×`h` box at (x, y) on `ctx`. */
function drawCover(ctx: CanvasRenderingContext2D, media: HTMLVideoElement | HTMLImageElement, x: number, y: number, w: number, h: number) {
  const mw = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
  const mh = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
  if (!mw || !mh) return;
  const scale = Math.max(w / mw, h / mh);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(media, (mw - sw) / 2, (mh - sh) / 2, sw, sh, x, y, w, h);
}

/** The best drawable inside `root`: a playing video, else the still. */
function drawable(root: Element | null): HTMLVideoElement | HTMLImageElement | null {
  if (!root) return null;
  const video = root.querySelector("video");
  if (video && video.readyState >= 2) return video;
  const img = root.querySelector("img");
  return img?.complete ? img : null;
}

/**
 * The five clips of the Features section. Before the cut: a wide 16:9 source
 * video. The cut: a scan line crosses it, the frame is sliced into five, and
 * the slices spread into five 9:16 clips, each wiping to its own footage, its
 * caption starting and its virality counting up. After: five playing clips.
 */
export function Wall({ clips, playing, onController, onSettled }: WallProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLUListElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const scanRef = useRef<HTMLDivElement>(null);
  const slotRefs = useRef<(HTMLLIElement | null)[]>([]);
  const glowRef = useRef<HTMLCanvasElement>(null);
  const timeline = useRef<gsap.core.Timeline | null>(null);
  const orderRef = useRef<number[]>(clips.map((_, index) => index));

  const [phase, setPhase] = useState<Phase>("source");
  const [landed, setLanded] = useState<boolean[]>(() => clips.map(() => false));
  const [counting, setCounting] = useState<boolean[]>(() => clips.map(() => false));
  const [presets, setPresets] = useState<Record<number, string>>({});
  // The clips' videos load once the cut starts (posters until then), so arriving fetches only the source.
  const [armed, setArmed] = useState(false);
  const [parked, setParked] = useState<readonly number[]>([]);

  const finish = useCallback(() => {
    const tl = timeline.current;
    if (tl) tl.progress(1);
    timeline.current = null;
    setPhase("done");
    setArmed(true);
    setLanded(clips.map(() => true));
  }, [clips]);

  // No cut: the finished wall at once (paused, or already seen this visit).
  useLayoutEffect(() => {
    if (phase !== "source") return;
    if (!playing || playedThisVisit()) finish();
  }, [playing, phase, finish]);

  useEffect(() => {
    if (phase === "done") onSettled();
  }, [phase, onSettled]);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  /** The cut. Runs once; a cut that may not play (paused, already seen) shows the finished wall instead. */
  const playCut = useCallback(() => {
    if (phaseRef.current !== "source" || timeline.current) return;
    if (!playingRef.current || playedThisVisit()) {
      finish();
      return;
    }
    const row = rowRef.current;
    const source = sourceRef.current;
    const scan = scanRef.current;
    if (!row || !source || !scan) {
      finish();
      return;
    }
    markPlayed();
    const rowBox = row.getBoundingClientRect();
    const rowH = row.offsetHeight;
    const unit = rowBox.width / row.offsetWidth || 1;
    // The source as laid out: as tall as the row, centred.
    const srcW = source.offsetWidth || (rowH * 16) / 9;
    const srcH = source.offsetHeight || rowH;
    const srcLeft = (row.offsetWidth - srcW) / 2;
    const srcTop = (rowH - srcH) / 2;
    const sliceW = srcW / SLICES;
    const slots = slotRefs.current;

    const parts = slots.map((slot, index) => {
      const frame = slot?.querySelector<HTMLElement>(".hw__frame") ?? null;
      const still = slot?.querySelector<HTMLCanvasElement>(".hw__cutsrc") ?? null;
      const reel = slot?.querySelector<HTMLElement>(".hw__reel") ?? null;
      const box = slot?.getBoundingClientRect();
      const slotLeft = box ? (box.left - rowBox.left) / unit : 0;
      const slotW = slot?.offsetWidth ?? 0;
      const dx = srcLeft + sliceW * (index + 0.5) - (slotLeft + slotW / 2);
      const crop = Math.max(0, (slotW - sliceW) / 2);
      return { frame, still, reel, dx, crop, slotLeft, slotW, index };
    });

    // Corners: the source's 20 px only on its outer edges, every clip 16 px once landed.
    const radii = (index: number, p: number) => {
      const left = index === 0 ? SOURCE_RADIUS : 0;
      const right = index === SLICES - 1 ? SOURCE_RADIUS : 0;
      const l = (left + (CLIP_RADIUS - left) * p).toFixed(2);
      const r = (right + (CLIP_RADIUS - right) * p).toFixed(2);
      return `${l}px ${r}px ${r}px ${l}px`;
    };

    const paint = (part: (typeof parts)[number], p: number) => {
      if (!part.frame) return;
      const c = part.crop * (1 - p);
      const v = (srcTop * (1 - p)).toFixed(2);
      part.frame.style.transform = `translate3d(${(part.dx * (1 - p)).toFixed(2)}px,0,0)`;
      part.frame.style.clipPath = `inset(${v}px ${c.toFixed(2)}px ${v}px ${c.toFixed(2)}px round ${radii(part.index, p)})`;
    };

    // Slices start hidden, sitting exactly on their part of the source; each clip wipes up over its slice.
    for (const part of parts) {
      paint(part, 0);
      if (part.reel) part.reel.style.clipPath = "inset(100% 0 0 0)";
      if (part.still) {
        part.still.style.left = `${srcLeft - (part.slotLeft + part.dx)}px`;
        part.still.style.width = `${srcW}px`;
        part.still.style.top = `${srcTop}px`;
        part.still.style.height = `${srcH}px`;
      }
    }
    scan.style.top = `${srcTop - 10}px`;
    scan.style.bottom = `${rowH - srcTop - srcH - 10}px`;
    gsap.set(scan, { x: srcLeft, opacity: 0 });

    const tl = gsap.timeline({
      onStart: () => setArmed(true),
      onComplete: () => {
        for (const part of parts) {
          if (part.frame) {
            part.frame.style.transform = "";
            part.frame.style.clipPath = "";
          }
          if (part.reel) part.reel.style.clipPath = "";
        }
        timeline.current = null;
        setPhase("done");
      },
    });
    timeline.current = tl;

    // 1. The scan line crosses the source; cut marks appear behind it.
    tl.to(scan, { opacity: 1, duration: 0.12 }, T_SCAN);
    tl.to(scan, { x: srcLeft + srcW, duration: SCAN_DUR, ease: "power2.inOut" }, T_SCAN);
    tl.to(scan, { opacity: 0, duration: 0.16 }, T_SLICE - 0.08);
    const marks = source.querySelectorAll<HTMLElement>(".hw__mark");
    marks.forEach((mark, k) => {
      tl.to(mark, { scaleY: 1, duration: 0.24, ease: EASE }, T_SCAN + (SCAN_DUR * (k + 1)) / SLICES + 0.04);
    });

    // 2. The frame freezes into five slices.
    tl.call(
      () => {
        const media = drawable(source);
        for (const part of parts) {
          const canvas = part.still;
          if (!canvas) continue;
          const ratio = Math.min(2, window.devicePixelRatio || 1);
          canvas.width = Math.round(srcW * ratio);
          canvas.height = Math.round(srcH * ratio);
          const ctx = canvas.getContext("2d");
          if (ctx && media) drawCover(ctx, media, 0, 0, canvas.width, canvas.height);
        }
        setPhase("cut");
      },
      undefined,
      T_SLICE,
    );

    // 3. Slices spread and grow to 9:16, centre first, each wiping to its own footage.
    for (const part of parts) {
      const at = T_SLICE + Math.abs(part.index - (SLICES - 1) / 2) * SLICE_STAGGER;
      const state = { p: 0, w: 0 };
      tl.to(state, { p: 1, duration: SLICE_DUR, ease: EASE, onUpdate: () => paint(part, state.p) }, at);
      tl.to(
        state,
        {
          w: 1,
          duration: WIPE_DUR,
          ease: EASE,
          onUpdate: () => {
            if (part.reel) part.reel.style.clipPath = `inset(${((1 - state.w) * 100).toFixed(2)}% 0 0 0)`;
          },
        },
        at + WIPE_DELAY,
      );
      // 4. It lands: caption speaks, virality counts up.
      tl.call(
        () => {
          setLanded((prior) => prior.map((value, i) => value || i === part.index));
          setCounting((prior) => prior.map((value, i) => value || i === part.index));
        },
        undefined,
        at + SLICE_DUR - 0.12,
      );
    }
  }, [finish]);

  // Unmounting mid-cut: jump it to its end so no inline styles are left half-way.
  useEffect(
    () => () => {
      timeline.current?.progress(1);
      timeline.current = null;
    },
    [],
  );

  // Pausing the page mid-cut finishes it (the finished wall is the paused state).
  useEffect(() => {
    if (!playing && timeline.current) finish();
  }, [playing, finish]);

  // The controller.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const handles: WallClip[] = clips.map((clip, index) => ({ el: slotRefs.current[index] as HTMLElement, clip, index }));
    const controller: WallController = {
      root: row,
      clips: handles,
      order: () => orderRef.current,
      setOrder(next, options) {
        const animate = options?.animate !== false;
        const unit = row.getBoundingClientRect().width / row.offsetWidth || 1;
        const before = handles.map((handle) => handle.el.getBoundingClientRect().left);
        orderRef.current = [...next];
        next.forEach((clipIndex, position) => {
          const el = handles[clipIndex]?.el;
          if (el) el.style.order = String(position);
        });
        if (!animate) return;
        handles.forEach((handle, i) => {
          const delta = ((before[i] ?? 0) - handle.el.getBoundingClientRect().left) / unit;
          if (Math.abs(delta) < 0.5) return;
          gsap.killTweensOf(handle.el);
          gsap.fromTo(
            handle.el,
            { x: delta, zIndex: delta < 0 ? 2 : 1 },
            { x: 0, duration: 0.9, ease: EASE, onComplete: () => gsap.set(handle.el, { clearProps: "zIndex,transform" }) },
          );
        });
      },
      reveal(clipIndex, options) {
        const animate = options?.animate !== false;
        const el = clipIndex === null ? null : handles[clipIndex]?.el;
        const current = Number(gsap.getProperty(row, "x")) || 0;
        let target = 0;
        if (el) {
          const box = row.getBoundingClientRect();
          const unit = box.width / row.offsetWidth || 1;
          const base = box.left - current * unit;
          const left = base + el.offsetLeft * unit;
          const right = left + el.offsetWidth * unit;
          const width = document.documentElement.clientWidth;
          if (left < REVEAL_MARGIN) target = (REVEAL_MARGIN - left) / unit;
          else if (right > width - REVEAL_MARGIN) target = (width - REVEAL_MARGIN - right) / unit;
        }
        gsap.killTweensOf(row);
        if (animate) gsap.to(row, { x: target, duration: 0.9, ease: EASE });
        else gsap.set(row, { x: target });
      },
      playIntro: playCut,
      finishIntro: () => {
        if (phaseRef.current !== "done") finish();
      },
      setPreset(clipIndex, presetId) {
        setPresets((prior) => {
          if ((prior[clipIndex] ?? null) === presetId) return prior;
          const next = { ...prior };
          if (presetId === null) delete next[clipIndex];
          else next[clipIndex] = presetId;
          return next;
        });
      },
      setParked(clipIndices) {
        setParked((prior) => (prior.length === clipIndices.length && prior.every((value, i) => value === clipIndices[i]) ? prior : [...clipIndices]));
      },
    };
    onController(controller);
    return () => onController(null);
  }, [clips, onController, finish, playCut]);

  // Ambient glow: a tiny live copy of the footage, blurred behind the wall.
  useEffect(() => {
    const canvas = glowRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (phase === "source") {
        const media = drawable(sourceRef.current);
        if (media) drawCover(ctx, media, canvas.width * 0.2, 0, canvas.width * 0.6, canvas.height);
        return;
      }
      const slots = slotRefs.current
        .filter((slot): slot is HTMLLIElement => Boolean(slot))
        .map((slot) => ({ slot, left: slot.getBoundingClientRect().left }))
        .sort((a, b) => a.left - b.left);
      const w = canvas.width / slots.length;
      slots.forEach(({ slot }, i) => {
        const media = drawable(slot.querySelector(".hw__reel"));
        if (media) drawCover(ctx, media, i * w, 0, w, canvas.height);
      });
    };
    draw();
    if (!playing) {
      const settle = window.setTimeout(draw, 600);
      return () => window.clearTimeout(settle);
    }
    const timer = window.setInterval(draw, 220);
    return () => window.clearInterval(timer);
  }, [phase, playing]);

  return (
    <div ref={rootRef} className="hw" data-phase={phase}>
      <canvas ref={glowRef} className="hw__glow" width={40} height={14} />
      <ul ref={rowRef} className="hw__row" aria-label="Clips found in the sample video">
        {clips.map((clip, index) => {
          const isParked = parked.includes(index);
          const presetId = presets[index] ?? clip.presetId;
          return (
            <li
              key={clip.id}
              ref={(node) => {
                slotRefs.current[index] = node;
              }}
              className="hw__slot"
              inert={isParked}
            >
              <span className="hw__lift">
                <span className="lp-sr">{`${clip.label}: ${clip.title}. ${clip.range}. Virality ${clip.score}.`}</span>
                <span className="hw__frame">
                  <canvas className="hw__cutsrc" />
                  <span className="hw__reel">
                    <Footage
                      poster={clip.poster}
                      video={clip.video}
                      alt={clip.alt}
                      playing={playing && !isParked}
                      load={armed}
                      sizes="400px"
                    />
                  </span>
                  {/* Mounted when the cut starts (built, clock stopped, invisible), so each speaks the moment its clip lands. */}
                  {armed || landed[index] ? (
                    <span className="hw__caption" data-in={landed[index] ? "" : undefined} aria-hidden="true">
                      <CaptionGuard resetKey={presetId}>
                        <ProductCaptionLazy
                          presetId={presetId}
                          words={[...clip.words]}
                          loopMs={CLIP_LOOP_MS}
                          playing={playing && (landed[index] ?? false)}
                          anchorYPct={presetId === clip.presetId ? clip.anchorYPct : undefined}
                          boost={clip.boost}
                          stillMs={(clip.words.at(-1)?.startMs ?? 0) + 900}
                        />
                      </CaptionGuard>
                    </span>
                  ) : null}
                  <span className="hw__score" data-in={landed[index] ? "" : undefined} aria-hidden="true">
                    <ScoreCount value={clip.score} run={counting[index] ?? false} />
                  </span>
                </span>
                {/* The project page's card text, shown under the clip once the wall stands as the Find the clips row: the
                    label (without its "Clip" word, so it fits a 137 px card at 1280×720) and the title. The time range
                    and the word Virality are in the lp-sr text only. */}
                <span className="hw__card" aria-hidden="true">
                  <span className="hw__card-label">{clip.label.replace(/^Clip /, "")}</span>
                  <span className="hw__card-title">{clip.title}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <div ref={sourceRef} className="hw__source" aria-hidden={phase !== "source"}>
        <Footage
          poster={SOURCE.poster}
          video={SOURCE.intro}
          alt={SOURCE.alt}
          playing={playing && phase === "source"}
          load={phase === "source"}
          sizes="760px"
        />
        {[1, 2, 3, 4].map((k) => (
          <span key={k} className="hw__mark" style={{ "--k": k } as CSSProperties} />
        ))}
        <span className="hw__badge">{SOURCE.length}</span>
      </div>
      <div ref={scanRef} className="hw__scan" aria-hidden="true" />
    </div>
  );
}

/** Counts 0 → value over 700 ms once `run` turns on; otherwise shows the value. */
function ScoreCount({ value, run }: { value: number; run: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || !run) return;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / COUNT_MS);
      node.textContent = String(Math.round(value * EASE(t)));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      node.textContent = String(value);
    };
  }, [run, value]);
  return (
    <span ref={ref} className="hw__score-num">
      {value}
    </span>
  );
}
