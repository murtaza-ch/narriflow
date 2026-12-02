"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useInView } from "../demo";
import { Footage, ProductLine, restMs, speak, useCaptionClock, useMotionOk } from "./extras-kit";

/** A saved Brand Template as the demo shows it: its caption style and the colours and face that style uses. */
export type BrandTemplateLook = { name: string; presetId: string; presetName: string; font: string; swatches: readonly string[] };

/** One clip with the caption look it had before a template was applied. */
type Clip = { key: string; video: string; poster: string; alt: string; presetId: string; presetName: string; phrase: string; anchorYPct: number };

const CLIPS: readonly Clip[] = [
  {
    key: "kitchen",
    video: "/landing/v6/kitchen-intro.mp4",
    poster: "/landing/v6/kitchen-intro.webp",
    alt: "A cook in his kitchen talking to camera",
    presetId: "pills",
    presetName: "Pills",
    phrase: "Three things, that's all",
    anchorYPct: 72,
  },
  {
    key: "mic",
    video: "/landing/v6/gold-mic.mp4",
    poster: "/landing/v6/gold-mic.webp",
    alt: "A podcast guest talking beside a hanging gold microphone",
    presetId: "headline",
    presetName: "Headline",
    phrase: "Best question we got",
    anchorYPct: 70,
  },
];

const LOOP_MS = 4200;
const FIRST_MS = 2600;
const STEP_MS = 5200;
const HOLD_MS = 9000;

/**
 * Two clips in two different caption looks, and the workspace's saved templates. Apply restyles the captions on both
 * clips to the template's look. Left alone it applies the first template, then switches between the two; a click
 * holds it for a while. Reduced motion or paused: the first template is already applied.
 */
export function BrandDemo({ templates }: { templates: readonly BrandTemplateLook[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const near = useInView(rootRef, "400px", { once: true });
  const inView = useInView(rootRef, "0px", { amount: 0.3 });
  const motion = useMotionOk();
  const [inside, setInside] = useState(false);
  const running = motion && inView;
  const [applied, setApplied] = useState<number | null>(null);
  const [sweep, setSweep] = useState(0);
  const [held, setHeld] = useState(false);
  const holdTimer = useRef(0);
  const auto = running && !inside && !held;
  const shown = motion ? applied : (applied ?? 0);
  const next = shown === null ? 0 : (shown + 1) % templates.length;

  const apply = (index: number) => {
    setApplied(index);
    setSweep((value) => value + 1);
  };

  useEffect(() => {
    if (!auto) return;
    const timer = window.setTimeout(
      () => {
        setApplied(next);
        setSweep((value) => value + 1);
      },
      applied === null ? FIRST_MS : STEP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [auto, applied, next]);
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  const choose = (index: number) => {
    apply(index);
    setHeld(true);
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => setHeld(false), HOLD_MS);
  };

  const template = shown === null ? null : templates[shown];
  const words = CLIPS.map((clip) => speak(clip.phrase, LOOP_MS, 250));
  const clock = useCaptionClock(running, LOOP_MS, Math.max(...words.map(restMs)), `${shown}`);

  return (
    <div
      ref={rootRef}
      className="mb"
      data-lp-demo=""
      onPointerEnter={(event) => event.pointerType === "mouse" && setInside(true)}
      onPointerLeave={() => setInside(false)}
    >
      <ul className="mb__clips" aria-label="Two clips">
        {CLIPS.map((clip, i) => {
          const presetId = template?.presetId ?? clip.presetId;
          const look = template ? template.name : clip.presetName;
          const clipWords = words[i] ?? [];
          return (
            <li key={clip.key} className="mb__clip" style={{ "--i": i } as CSSProperties}>
              <Footage
                src={clip.video}
                poster={clip.poster}
                alt={clip.alt}
                near={near}
                play={running}
                sizes="(max-width: 700px) 45vw, 320px"
                className="mb__foot"
              />
              <span className="mb__shade" aria-hidden="true" />
              <div key={presetId} className="mb__line">
                <ProductLine presetId={presetId} words={clipWords} time={clock} anchorYPct={clip.anchorYPct} boost={1.6} stillMs={restMs(clipWords)} />
              </div>
              <span key={`sweep-${sweep}`} className="mb__sweep" data-on={sweep > 0 ? "" : undefined} aria-hidden="true" />
              <span className="mb__look" data-brand={template ? "" : undefined}>
                {template ? (
                  <span className="mb__look-dots" aria-hidden="true">
                    {template.swatches.map((colour) => (
                      <span key={colour} style={{ background: colour }} />
                    ))}
                  </span>
                ) : null}
                {look}
              </span>
            </li>
          );
        })}
      </ul>

      <div className="mb__panel">
        <p className="mb__label">Brand templates</p>
        <ul className="mb__templates">
          {templates.map((entry, i) => {
            const on = shown === i;
            return (
              <li key={entry.name} className="mb__template" data-on={on ? "" : undefined}>
                <span className="mb__swatches" aria-hidden="true">
                  {entry.swatches.map((colour) => (
                    <span key={colour} style={{ background: colour }} />
                  ))}
                </span>
                <span className="mb__meta">
                  <span className="mb__name">{entry.name}</span>
                  <span className="mb__detail">
                    {entry.presetName} · {entry.font}
                  </span>
                </span>
                <button
                  type="button"
                  className="mb__apply"
                  data-on={on ? "" : undefined}
                  data-auto={auto && !on && i === next ? "" : undefined}
                  style={{ "--step": `${applied === null ? FIRST_MS : STEP_MS}ms` } as CSSProperties}
                  aria-pressed={on}
                  aria-label={on ? `${entry.name} is applied to both clips` : `Apply ${entry.name} to both clips`}
                  onClick={() => choose(i)}
                >
                  <span className="mb__apply-fill" aria-hidden="true" />
                  {on ? (
                    <>
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d="m3.5 8.5 3 3 6-7" />
                      </svg>
                      Applied
                    </>
                  ) : (
                    "Apply"
                  )}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mb__note" aria-live="polite">
          {template ? `${template.name} is on both clips.` : "Each clip has its own look."}
        </p>
      </div>
    </div>
  );
}
