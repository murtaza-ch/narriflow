"use client";

import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import { ProductCaptionLazy } from "../caption/lazy";
import { useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import { CaptionGuard } from "../hero/caption-guard";
import { Footage } from "../hero/footage";
import { HERO_CLIPS, SOURCE, speakWords } from "../hero/hero-data";

/*
 * The three small visuals of "How it works". Each plays once, the first time
 * its frame is well inside the viewport, as a list of stages at fixed times.
 * Reduced motion, the page pause control, or pausing mid-way show the last
 * stage: the finished picture.
 */

/** Stage index: 0 before it plays; `times.length` once finished. */
function useStages(ref: RefObject<HTMLElement | null>, times: readonly number[]): number {
  const [stage, setStage] = useState(0);
  const { paused } = usePageMotion();
  const reduced = useReducedMotion();
  const still = paused || reduced;
  const stillRef = useRef(still);
  stillRef.current = still;
  const started = useRef(false);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || started.current) return;
        started.current = true;
        observer.disconnect();
        if (stillRef.current) {
          setStage(times.length);
          return;
        }
        times.forEach((at, index) => {
          timers.current.push(window.setTimeout(() => setStage((prior) => Math.max(prior, index + 1)), at));
        });
      },
      { threshold: 0.55 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      for (const timer of timers.current) window.clearTimeout(timer);
      timers.current = [];
    };
  }, [ref, times]);

  // Paused or reduced mid-way: the finished picture.
  useEffect(() => {
    if (!still || !started.current) return;
    for (const timer of timers.current) window.clearTimeout(timer);
    timers.current = [];
    setStage(times.length);
  }, [still, times.length]);

  return stage;
}

/** Footage may run: the page is not paused and motion is not reduced. */
function useFootageMay(): boolean {
  const { paused } = usePageMotion();
  const reduced = useReducedMotion();
  return !paused && !reduced;
}

/* ---------- 1. Paste a link ---------- */

const LINK_TEXT = "youtube.com/watch?v=studio-hours-48";
/** Typing starts, the button is pressed, the source card arrives, the progress fills, the clips are found. */
const LINK_TIMES = [350, 1850, 2150, 2450, 4300] as const;
const TYPE_MS = 1300;

export function LinkStep() {
  const ref = useRef<HTMLDivElement>(null);
  const stage = useStages(ref, LINK_TIMES);
  const may = useFootageMay();
  const [typed, setTyped] = useState(0);
  const done = stage >= LINK_TIMES.length;

  useEffect(() => {
    if (stage !== 1) return;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / TYPE_MS);
      setTyped(Math.round(LINK_TEXT.length * t));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [stage]);

  const shownText = stage >= 2 ? LINK_TEXT : LINK_TEXT.slice(0, typed);

  return (
    <div ref={ref} className="lx-hv lx-link" data-stage={stage}>
      <div className="lx-link__field">
        <svg className="lx-link__icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
        </svg>
        <span className="lx-link__text">
          {shownText || <span className="lx-link__placeholder">Paste a video link…</span>}
          {stage === 1 ? <span className="lx-link__caret" /> : null}
        </span>
        <span className="lx-link__go" data-pressed={stage === 2 ? "" : undefined}>
          Get clips
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </span>
      </div>
      {/* The other ways in, as the product's home shows them under its field. */}
      <div className="lx-link__alts">
        <span className="lx-link__alt">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9M4.5 14.5v2.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-2.5" />
          </svg>
          Upload a file
        </span>
        <span className="lx-link__alt">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5.5 11a7.5 7.5 0 0 1 7.5 7.5M5.5 5.5a13 13 0 0 1 13 13" />
            <circle cx="6.5" cy="17.5" r="1.4" />
          </svg>
          Import a podcast
        </span>
      </div>
      <div className="lx-link__card">
        <span className="lx-link__thumb">
          <Footage poster={SOURCE.poster} video={SOURCE.intro} alt="" playing={may && stage >= 3} load={may && stage >= 3} sizes="200px" />
          <span className="lx-link__len">{SOURCE.length}</span>
        </span>
        <span className="lx-link__meta">
          <span className="lx-link__title">Studio Hours · Episode 112</span>
          <span className="lx-link__status">{done ? "5 clips found" : "Finding the clips"}</span>
          <span className="lx-link__bar">
            <span className="lx-link__fill" />
          </span>
        </span>
      </div>
    </div>
  );
}

/* ---------- 2. Pick the clips ---------- */

/** Three of the hero's clips, in timeline order as they arrive. */
const RANK_CLIPS = ["c1", "c3", "c4"].flatMap((id) => HERO_CLIPS.filter((clip) => clip.id === id));
const BY_SCORE = [...RANK_CLIPS].sort((a, b) => b.score - a.score).map((clip) => clip.id);
/** Rows arrive, the list sorts by virality, the top two are kept, the top clip plays. */
const RANK_TIMES = [250, 1700, 2700, 3100] as const;

export function RankStep() {
  const ref = useRef<HTMLDivElement>(null);
  const stage = useStages(ref, RANK_TIMES);
  const may = useFootageMay();
  const sorted = stage >= 2;

  return (
    <div ref={ref} className="lx-hv lx-rank" data-stage={stage}>
      <div className="lx-rank__head">
        <span className="lx-rank__count">Clips · 5</span>
        <span className="lx-rank__sort">
          <span className="lx-rank__sort-mask">
            <span key={sorted ? "v" : "t"} className="lx-rank__sort-label">
              {sorted ? "Virality" : "Timeline order"}
            </span>
          </span>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6l4 4 4-4" />
          </svg>
        </span>
      </div>
      <ul className="lx-rank__list">
        {RANK_CLIPS.map((clip, index) => {
          const position = sorted ? BY_SCORE.indexOf(clip.id) : index;
          const kept = stage >= 3 && position < 2;
          return (
            <li key={clip.id} className="lx-rank__row" style={{ "--pos": position, "--i": index } as CSSProperties}>
              <span className="lx-rank__check" data-on={kept ? "" : undefined} aria-hidden="true">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
              </span>
              <span className="lx-rank__thumb">
                <Footage poster={clip.poster} video={clip.video} alt="" playing={may && stage >= 4 && position === 0} load={may && stage >= 4 && position === 0} sizes="80px" />
              </span>
              <span className="lx-rank__meta">
                <span className="lx-rank__title">{clip.title}</span>
                <span className="lx-rank__range">{clip.range}</span>
              </span>
              <span className="lx-rank__score">
                <span className="lx-rank__num">{clip.score}</span>
                <span className="lx-rank__vir">Virality</span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- 3. Caption and post ---------- */

export type StepPlatform = { id: string; name: string };

const MARKS: Record<string, string> = {
  tiktok: "/images/social/tiktok-dark.svg",
  youtube: "/images/social/youtube.svg",
  instagram: "/images/social/instagram.svg",
};
/** Sample schedule. */
const SLOTS = ["Thu 6:00 PM", "Fri 12:30 PM", "Sat 9:00 AM"];
const CLIP = HERO_CLIPS.find((clip) => clip.id === "c5") ?? HERO_CLIPS[0];
const CAPTION_LOOP_MS = 4200;
const CAPTION_WORDS = speakWords("This one goes out today", CAPTION_LOOP_MS, 160, 240);
/** The clip appears, its caption starts, then the posts are scheduled one by one. */
const CAPTION_TIMES = [200, 900, 2000] as const;

export function CaptionStep({ platforms }: { platforms: readonly StepPlatform[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stage = useStages(ref, CAPTION_TIMES);
  const may = useFootageMay();

  return (
    <div ref={ref} className="lx-hv lx-post" data-stage={stage}>
      <div className="lx-post__clip">
        <Footage poster={CLIP?.poster ?? ""} video={CLIP?.video} alt="" playing={may && stage >= 1} load={may && stage >= 1} sizes="220px" />
        <span className="lx-post__cap">
          {stage >= 2 ? (
            <CaptionGuard resetKey="pills">
              <ProductCaptionLazy
                presetId="pills"
                words={CAPTION_WORDS}
                loopMs={CAPTION_LOOP_MS}
                anchorYPct={CLIP?.anchorYPct ?? 70}
                boost={2.5}
                stillMs={(CAPTION_WORDS.at(-1)?.startMs ?? 0) + 600}
              />
            </CaptionGuard>
          ) : null}
        </span>
      </div>
      <ul className="lx-post__list">
        {platforms.map((platform, index) => (
          <li key={platform.id} className="lx-post__row" style={{ "--i": index } as CSSProperties}>
            <span className="lx-post__mark">
              <img src={MARKS[platform.id]} alt="" width={22} height={22} />
            </span>
            <span className="lx-post__meta">
              <span className="lx-post__name">{platform.name}</span>
              <span className="lx-post__when">{SLOTS[index]}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
