"use client";

import { useEffect, useMemo, useState } from "react";
import { ProductCaptionLazy } from "../../(home)/_landing/caption/lazy";
import type { CaptionClock, CaptionWord } from "../../(home)/_landing/caption/types";
import { PageMotionProvider, usePageMotion } from "../../(home)/_landing/demo/page-motion";

/** Even word timings for a phrase: a longer word takes longer, as speech does. */
function timed(text: string, startMs = 200): CaptionWord[] {
  let t = startMs;
  return text.split(" ").map((word) => {
    const duration = 200 + 40 * word.replace(/[^\p{L}]/gu, "").length;
    const out = { text: word, startMs: t, endMs: t + duration };
    t += duration + 30;
    return out;
  });
}

const PHRASE = timed("I almost quit the show in year one");
const HEADLINE = [
  { text: "Clips", startMs: 150, endMs: 700 },
  { text: "out.", startMs: 720, endMs: 1500 },
];
const HEADLINE_PRESETS = ["hollow", "dossier", "lyrics", "headline", "editorial", "boom", "hype"];
const HEADLINE_LOOP_MS = 2400;

const FRAMES: readonly { id: string; backdrop: string }[] = [
  { id: "hollow", backdrop: "brick-street" },
  { id: "dossier", backdrop: "dark-studio" },
  { id: "lyrics", backdrop: "dark-studio" },
  { id: "dialogue", backdrop: "bright-room" },
  { id: "headline", backdrop: "green-studio" },
  { id: "editorial", backdrop: "lamp-study" },
  { id: "boom", backdrop: "brick-street" },
  { id: "hype", backdrop: "dark-studio" },
  { id: "glint", backdrop: "bright-room" },
  { id: "marquee", backdrop: "warm-podcast" },
  { id: "bold-pop", backdrop: "dark-studio" },
  { id: "karaoke", backdrop: "navy-podcast" },
];

/** One clock for the headline: its time loops every 2.4 s and each loop is the next preset. */
function useHeadlineClock(): { clock: CaptionClock; presetId: string } {
  const [start] = useState(() => performance.now());
  const clock = useMemo<CaptionClock>(() => {
    const listeners = new Set<() => void>();
    let frame = 0;
    const tick = () => {
      for (const listener of listeners) listener();
      frame = requestAnimationFrame(tick);
    };
    return {
      get: () => (performance.now() - start) % HEADLINE_LOOP_MS,
      subscribe(cb) {
        listeners.add(cb);
        if (listeners.size === 1) frame = requestAnimationFrame(tick);
        return () => {
          listeners.delete(cb);
          if (listeners.size === 0) cancelAnimationFrame(frame);
        };
      },
    };
  }, [start]);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let timer = 0;
    const next = () => {
      const elapsed = performance.now() - start;
      setIndex(Math.floor(elapsed / HEADLINE_LOOP_MS) % HEADLINE_PRESETS.length);
      timer = window.setTimeout(next, HEADLINE_LOOP_MS - (elapsed % HEADLINE_LOOP_MS) + 1);
    };
    next();
    return () => window.clearTimeout(timer);
  }, [start]);
  return { clock, presetId: HEADLINE_PRESETS[index]! };
}

function PauseFromQuery({ paused }: { paused: boolean }) {
  const { setPaused } = usePageMotion();
  useEffect(() => {
    if (paused) setPaused(true);
  }, [paused, setPaused]);
  return null;
}

function Headline({ at }: { at: { t: number; h: number } | null }) {
  const live = useHeadlineClock();
  const presetId = at ? HEADLINE_PRESETS[at.h % HEADLINE_PRESETS.length]! : live.presetId;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 24, marginBottom: 20 }}>
      <div style={{ font: "500 64px/0.94 var(--font-geist-sans), system-ui", letterSpacing: "-0.055em", color: "#fff", whiteSpace: "nowrap" }}>Long video in.</div>
      <div style={{ position: "relative", height: 96, flex: 1, minWidth: 0 }} data-headline={presetId}>
        <ProductCaptionLazy presetId={presetId} words={HEADLINE} time={at ? 1400 : live.clock} fit="line" />
      </div>
      <div style={{ font: "12px/1.4 ui-monospace, monospace", color: "#8a8a8a", width: 80 }}>{presetId}</div>
    </div>
  );
}

function Frame({ id, backdrop, cards, t }: { id: string; backdrop: string; cards: boolean; t: number | null }) {
  const width = cards ? 150 : 172;
  return (
    <figure style={{ margin: 0, display: "flex", gap: 6 }}>
      <div
        data-frame={id}
        style={{ position: "relative", width, aspectRatio: cards ? "4 / 5" : "9 / 16", overflow: "hidden", borderRadius: 10, background: "#111" }}
      >
        <img
          src={`/images/caption-backdrops/${backdrop}.webp`}
          alt=""
          style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", objectPosition: cards ? "50% 10%" : "50% 30%" }}
        />
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(0,0,0,.05) 30%, rgba(0,0,0,.35) 100%)" }} />
        <ProductCaptionLazy
          presetId={id}
          words={PHRASE}
          {...(t === null ? {} : { time: t })}
          {...(cards ? { boost: 1.55, anchorYPct: 66 } : {})}
          fallback={<div style={{ position: "absolute", left: 8, bottom: 8, font: "10px ui-monospace, monospace", color: "#999" }}>loading</div>}
        />
        <figcaption style={{ position: "absolute", left: 6, top: 5, font: "11px/1 ui-monospace, monospace", color: "#fff", background: "rgba(0,0,0,.55)", padding: "3px 5px", borderRadius: 4 }}>
          {id}
        </figcaption>
      </div>
      {cards ? (
        <img src={`/caption-cards/${id}.webp`} alt="" style={{ width, aspectRatio: "4 / 5", borderRadius: 10, background: "#111" }} />
      ) : null}
    </figure>
  );
}

export function LandingCaptions({ paused, cards, at }: { paused: boolean; cards: boolean; at: { t: number; h: number } | null }) {
  return (
    <PageMotionProvider>
      <PauseFromQuery paused={paused} />
      <main style={{ minHeight: "100vh", background: "#000", padding: "20px 24px", boxSizing: "border-box" }}>
        <Headline at={at} />
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${cards ? 4 : 6}, max-content)`, gap: cards ? 12 : 14, justifyContent: "center" }}>
          {FRAMES.map((frame) => (
            <Frame key={frame.id} id={frame.id} backdrop={frame.backdrop} cards={cards} t={at?.t ?? null} />
          ))}
        </div>
      </main>
    </PageMotionProvider>
  );
}
