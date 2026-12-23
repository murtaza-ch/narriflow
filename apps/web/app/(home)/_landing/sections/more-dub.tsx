"use client";

import { type CSSProperties, useRef, useState } from "react";
import { useInView, waveformBars } from "../demo";
import { Footage, ProductLine, restMs, rovingKey, speak, useAutoStep, useCaptionClock, useMotionOk } from "./extras-kit";

/*
 * Voice-over dubbing: one clip, a new voice track per language. These are eight of the product's dub
 * languages (`DUB_LANGUAGES` in `packages/validators/src/dubbing.ts`), the source language first; the
 * label gives the full count. The dub's video carries captions in the dubbed language (`dubCaptionWords`,
 * `apps/media/src/tasks/dub-placement.ts`), so the caption line changes with the voice. The voice name
 * is the panel's default (`marin`).
 */

type Language = { code: string; name: string; line: string };

const LANGUAGES: readonly Language[] = [
  { code: "en", name: "English", line: "This changed everything for me" },
  { code: "es", name: "Spanish", line: "Esto me lo cambió todo" },
  { code: "fr", name: "French", line: "Tout a changé pour moi" },
  { code: "de", name: "German", line: "Das hat alles verändert" },
  { code: "pt", name: "Portuguese", line: "Isso mudou tudo para mim" },
  { code: "hi", name: "Hindi", line: "इसने सब कुछ बदल दिया" },
  { code: "ur", name: "Urdu", line: "اس نے سب کچھ بدل دیا" },
  { code: "ja", name: "Japanese", line: "これで すべてが 変わった" },
];

const LOOP_MS = 3600;
const STEP_MS = 3600;
const PRESET = "lyrics";
const BARS = 46;

export function DubDemo({ languageCount }: { languageCount: number }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const near = useInView(rootRef, "400px", { once: true });
  const inView = useInView(rootRef, "0px", { amount: 0.3 });
  const motion = useMotionOk();
  const [inside, setInside] = useState(false);
  const running = motion && inView;
  // Reduced motion or paused: the finished state is a dub already picked (Spanish).
  const { index, pick, auto } = useAutoStep(LANGUAGES.length, running && !inside, STEP_MS, 9000, 1);
  const language = LANGUAGES[index] ?? LANGUAGES[0]!;
  const words = speak(language.line, LOOP_MS, 260);
  const clock = useCaptionClock(running, LOOP_MS, restMs(words), language.code);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const choose = (next: number) => {
    pick(next);
    buttons.current[next]?.focus();
  };

  return (
    <div
      ref={rootRef}
      className="md"
      data-lp-demo=""
      onPointerEnter={(event) => event.pointerType === "mouse" && setInside(true)}
      onPointerLeave={() => setInside(false)}
    >
      <div className="md__clip">
        <Footage
          src="/landing/v6/terracotta-story.mp4"
          poster="/landing/v6/terracotta-story.webp"
          alt="A speaker in a headwrap telling a story against a terracotta wall"
          near={near}
          play={running}
          sizes="(max-width: 700px) 50vw, 300px"
          className="md__foot"
        />
        <span className="md__shade" aria-hidden="true" />
        <div key={language.code} className="md__line">
          <ProductLine presetId={PRESET} words={words} time={clock} anchorYPct={70} boost={1.7} stillMs={restMs(words)} />
        </div>
        <span className="md__voice">
          <span className="md__voice-dot" aria-hidden="true" />
          {language.name} voice
        </span>
      </div>

      <div className="md__side">
        <p className="md__label" aria-hidden="true">
          {`Dub into ${languageCount} languages`}
        </p>
        <fieldset className="md__langs">
          <legend className="xk-sr">{`Dub into ${languageCount} languages, for example`}</legend>
          {LANGUAGES.map((entry, i) => {
            const on = i === index;
            return (
              <button
                key={entry.code}
                ref={(node) => {
                  buttons.current[i] = node;
                }}
                type="button"
                aria-pressed={on}
                className="md__lang"
                data-on={on ? "" : undefined}
                data-auto={on && auto ? "" : undefined}
                style={{ "--step": `${STEP_MS}ms` } as CSSProperties}
                onClick={() => pick(i)}
                onKeyDown={(event) => {
                  const next = rovingKey(event.key, i, LANGUAGES.length, true);
                  if (next === null) return;
                  event.preventDefault();
                  choose(next);
                }}
              >
                <span className="md__code">{entry.code.toUpperCase()}</span>
                <span className="md__name">{entry.name}</span>
                <span className="md__progress" aria-hidden="true" />
              </button>
            );
          })}
        </fieldset>
      </div>

      <div className="md__tracks" aria-hidden="true">
        <Track label="Original" seed="original" muted />
        <Track key={language.code} label={`${language.name} voice`} seed={`dub-${language.code}`} />
      </div>
      <p className="xk-sr" aria-live="polite">
        {`${language.name} voice track. Caption: ${language.line}`}
      </p>
    </div>
  );
}

/** One lane of the timeline: its name and a waveform that grows in, bar by bar, when it appears. */
function Track({ label, seed, muted = false }: { label: string; seed: string; muted?: boolean }) {
  const heights = waveformBars(seed, BARS);
  return (
    <div className="md__track" data-muted={muted ? "" : undefined}>
      <span className="md__track-name">
        {muted ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 6h2.5L9 3v10L5.5 10H3zM11.5 6l3 4M14.5 6l-3 4" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 6h2.5L9 3v10L5.5 10H3zM11.5 5.5a3.5 3.5 0 0 1 0 5M13 4a6 6 0 0 1 0 8" />
          </svg>
        )}
        {label}
      </span>
      <span className="md__wave">
        {heights.map((height, i) => (
          <span key={i} style={{ "--h": height, "--i": i } as CSSProperties} />
        ))}
      </span>
    </div>
  );
}
