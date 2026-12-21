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

/** The button is pressed, then the video arrives. */
const PASTE_TIMES = [700, 950] as const;

export function PasteStep() {
  const ref = useRef<HTMLDivElement>(null);
  const stage = useStages(ref, PASTE_TIMES);
  const may = useFootageMay();

  return (
    <div ref={ref} className="lx-hv lx-paste" data-stage={stage}>
      <div className="lx-paste__field">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2" />
          <path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2" />
        </svg>
        <span className="lx-paste__hint">Add your link</span>
        <span className="lx-paste__go" data-pressed={stage === 1 ? "" : undefined}>
          Get clips
        </span>
      </div>
      <div className="lx-paste__video">
        <div className="lx-paste__source">
          <Footage poster={SOURCE.poster} video={SOURCE.intro} alt={SOURCE.alt} playing={may && stage >= 2} load={may && stage >= 2} sizes="520px" />
          <span className="lx-paste__len">{SOURCE.length}</span>
        </div>
      </div>
    </div>
  );
}

/* ---------- 2. Pick the clips ---------- */

/** Three of the hero's clips, best first. */
const PICK_CLIPS = ["c1", "c3", "c4"].flatMap((id) => HERO_CLIPS.filter((clip) => clip.id === id)).sort((a, b) => b.score - a.score);
/** Rows arrive, then the top two are kept one by one. */
const PICK_TIMES = [200, 1100, 1450] as const;

export function PickStep() {
  const ref = useRef<HTMLUListElement>(null);
  const stage = useStages(ref, PICK_TIMES);

  return (
    <ul ref={ref} className="lx-hv lx-pick" data-stage={stage}>
      {PICK_CLIPS.map((clip, index) => {
        const kept = index < 2;
        return (
          <li key={clip.id} className="lx-pick__row" style={{ "--i": index } as CSSProperties} data-left={!kept && stage >= PICK_TIMES.length ? "" : undefined}>
            <span className="lx-pick__check" data-on={kept && stage >= index + 2 ? "" : undefined} aria-hidden="true">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8.5l3 3 6-7" />
              </svg>
            </span>
            <span className="lx-pick__thumb">
              <Footage poster={clip.poster} alt="" playing={false} sizes="60px" />
            </span>
            <span className="lx-pick__name">
              {clip.title}
              <small>{clip.durationSec} seconds</small>
            </span>
            <span className="lx-pick__score">
              <span className="lp-sr">Score </span>
              {clip.score}
            </span>
          </li>
        );
      })}
    </ul>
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
/** The clip plays with its caption, then the posts arrive one by one. */
const POST_TIMES = [200, 1000] as const;

export function PostStep({ platforms }: { platforms: readonly StepPlatform[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const stage = useStages(ref, POST_TIMES);
  const may = useFootageMay();

  return (
    <div ref={ref} className="lx-hv lx-send" data-stage={stage}>
      <div className="lx-send__clip">
        <Footage poster={CLIP?.poster ?? ""} video={CLIP?.video} alt={CLIP?.alt ?? ""} playing={may && stage >= 1} load={may && stage >= 1} sizes="220px" />
        <span className="lx-send__cap">
          {stage >= 1 ? (
            <CaptionGuard resetKey="pills">
              <ProductCaptionLazy
                presetId="pills"
                words={CAPTION_WORDS}
                loopMs={CAPTION_LOOP_MS}
                anchorYPct={CLIP?.anchorYPct ?? 70}
                boost={2.3}
                stillMs={(CAPTION_WORDS.at(-1)?.startMs ?? 0) + 600}
              />
            </CaptionGuard>
          ) : null}
        </span>
      </div>
      <ul className="lx-send__list">
        {platforms.map((platform, index) => (
          <li key={platform.id} className="lx-send__row" style={{ "--i": index } as CSSProperties}>
            <img src={MARKS[platform.id]} alt="" width={24} height={24} />
            <span>{platform.name}</span>
            <small>{SLOTS[index]}</small>
          </li>
        ))}
      </ul>
    </div>
  );
}
