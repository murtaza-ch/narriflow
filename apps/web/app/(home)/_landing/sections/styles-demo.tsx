"use client";

import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { createLoopClock } from "../caption/clock";
import { type CaptionClock, ProductCaptionLazy } from "../caption/lazy";
import { useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import { CaptionGuard } from "../hero/caption-guard";
import { speakWords } from "../hero/hero-data";

export type StylePreset = { id: string; name: string; group: string };

const VIDEO = "/landing/v6/gold-mic.mp4";
const POSTER = "/landing/v6/gold-mic.webp";
const ALT = "A podcast guest in a mustard shirt talking beside a gold microphone";
const PHRASE = "Here is what nobody tells you";
/** One pass of the phrase: spoken at an even pace so every cue gets its moment, then held. All four clips share it. */
const LOOP_MS = 5000;
const WORDS = speakWords(PHRASE, LOOP_MS, 200, 460, LOOP_MS - 360);
/** Paused or reduced motion: the phrase complete, at rest. */
const STILL_MS = (WORDS.at(-1)?.startMs ?? 0) + 900;
/** Caption centre, percent of frame height: under the hands, above the glass, the same line in all four. */
const ANCHOR_Y = 66;
/** Left alone, one clip changes style this often (the bar under it fills over the same time). */
const AUTO_MS = 4600;
/** After the visitor picks or shuffles, the automatic change waits this long. */
const HOLD_MS = 9000;
/** Shuffle deals the four new styles this far apart, left to right. */
const DEAL_STAGGER_MS = 110;
const SLOTS = 4;

type Slot = { id: string; changedAt: number; delayMs: number; rev: number };

/**
 * Four tall copies of one clip, each captioned live in a different preset by
 * the product painter on one shared clock. A row of preset names changes the
 * clip the visitor last pointed at (else the one unchanged longest); Shuffle
 * deals four new ones; left alone, one clip changes every few seconds. One
 * decoded video feeds all four (the other three copy its frames to canvases).
 */
export function StylesDemo({ presets }: { presets: readonly StylePreset[] }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [slots, setSlots] = useState<Slot[]>(() =>
    presets.slice(0, SLOTS).map((preset, index) => ({ id: preset.id, changedAt: index, delayMs: 0, rev: 0 })),
  );
  const stamp = useRef(SLOTS);
  const cursor = useRef(SLOTS);
  const [target, setTarget] = useState<number | null>(null);
  const [held, setHeld] = useState(false);
  const holdTimer = useRef(0);

  // Near: load the video and the painters. In view: play.
  const [near, setNear] = useState(false);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const nearby = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        setNear(true);
        nearby.disconnect();
      }
    }, { rootMargin: "600px 0px" });
    const visible = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? false), { threshold: 0.2 });
    nearby.observe(node);
    visible.observe(node);
    return () => {
      nearby.disconnect();
      visible.disconnect();
    };
  }, []);

  const { paused } = usePageMotion();
  const reduced = useReducedMotion();
  const running = near && inView && !paused && !reduced;

  // One caption clock for all four.
  const [clock] = useState(() => createLoopClock(LOOP_MS));
  useEffect(() => clock.setRunning(running), [clock, running]);
  useEffect(() => () => clock.setRunning(false), [clock]);
  const time = useMemo<CaptionClock>(() => ({ get: () => clock.getSnapshot() * 1000, subscribe: (listener) => clock.subscribe(listener) }), [clock]);

  // Narrow screens show the clips in one snapping row, smaller: the captions are drawn a little larger over true scale.
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 700px)");
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const boost = narrow ? 1.75 : 1.5;

  // The one video, and the canvases that copy its frames.
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const [copying, setCopying] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !near || reduced) return;
    if (running) {
      video.play().catch(() => {
        // Autoplay refused: the stills stay.
      });
    } else video.pause();
  }, [near, running, reduced]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !near || reduced) return;
    let handle = 0;
    let frame = 0;
    let live = true;
    const draw = () => {
      if (video.readyState < 2) return;
      for (const canvas of canvases.current) {
        if (!canvas) continue;
        const width = Math.min(720, Math.round(canvas.clientWidth * Math.min(2, window.devicePixelRatio || 1)));
        if (width <= 0) continue;
        const height = Math.round((width * 16) / 9);
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        canvas.getContext("2d")?.drawImage(video, 0, 0, width, height);
      }
      setCopying(true);
    };
    const hasFrameCallback = "requestVideoFrameCallback" in video;
    const loop = () => {
      if (!live) return;
      draw();
      if (hasFrameCallback) handle = video.requestVideoFrameCallback(loop);
      else frame = requestAnimationFrame(loop);
    };
    const onSeeked = () => draw();
    video.addEventListener("loadeddata", onSeeked);
    video.addEventListener("seeked", onSeeked);
    loop();
    return () => {
      live = false;
      if (hasFrameCallback && handle) video.cancelVideoFrameCallback(handle);
      cancelAnimationFrame(frame);
      video.removeEventListener("loadeddata", onSeeked);
      video.removeEventListener("seeked", onSeeked);
    };
  }, [near, reduced]);

  const shown = useMemo(() => new Set(slots.map((slot) => slot.id)), [slots]);
  const oldest = useMemo(() => {
    let best = 0;
    slots.forEach((slot, index) => {
      if (slot.changedAt < (slots[best]?.changedAt ?? Number.POSITIVE_INFINITY)) best = index;
    });
    return best;
  }, [slots]);

  const hold = useCallback(() => {
    setHeld(true);
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => setHeld(false), HOLD_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);

  const place = useCallback((index: number, id: string, delayMs = 0) => {
    setSlots((prior) =>
      prior.map((slot, i) => (i === index ? { id, changedAt: stamp.current++, delayMs, rev: slot.rev + 1 } : slot)),
    );
  }, []);

  const [pulse, setPulse] = useState<{ index: number; key: number } | null>(null);
  const choose = (id: string) => {
    hold();
    const at = slots.findIndex((slot) => slot.id === id);
    if (at >= 0) {
      setPulse({ index: at, key: Date.now() });
      return;
    }
    place(target ?? oldest, id);
  };

  const shuffle = () => {
    hold();
    const pool = presets.filter((preset) => !shown.has(preset.id)).map((preset) => preset.id);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j] as string, pool[i] as string];
    }
    setSlots((prior) =>
      prior.map((slot, index) => {
        const id = pool[index];
        return id ? { id, changedAt: stamp.current++, delayMs: index * DEAL_STAGGER_MS, rev: slot.rev + 1 } : slot;
      }),
    );
  };

  // The automatic change: the next preset in list order that is not on screen goes to the oldest clip.
  const advance = useCallback(() => {
    for (let step = 0; step < presets.length; step++) {
      const preset = presets[cursor.current % presets.length];
      cursor.current += 1;
      if (preset && !shown.has(preset.id)) {
        place(oldest, preset.id);
        return;
      }
    }
  }, [presets, shown, oldest, place]);

  const auto = !held && !reduced;
  const names = slots.map((slot) => presets.find((preset) => preset.id === slot.id)?.name ?? slot.id);

  return (
    <div ref={rootRef} className="lx-sd" data-lp-demo="">
      <ul className="lx-sd__clips" aria-label="The same clip in four caption styles">
        {slots.map((slot, index) => {
          const preset = presets.find((entry) => entry.id === slot.id);
          return (
            <li key={index} className="lx-sd__item">
              <button
                type="button"
                className="lx-sd__clip"
                data-target={target === index ? "" : undefined}
                aria-pressed={target === index}
                aria-label={`Clip ${index + 1}, ${preset?.name ?? slot.id}. Pick a style below to change this clip.`}
                onPointerEnter={(event) => {
                  if (event.pointerType === "mouse") setTarget(index);
                }}
                onClick={() => setTarget(index)}
              >
                <span className="lx-sd__media">
                  <Image className="lx-sd__poster" src={POSTER} alt={index === 0 ? ALT : ""} fill sizes="(max-width: 700px) 56vw, 340px" />
                  {index === 0 ? (
                    near && !reduced ? (
                      <video
                        ref={videoRef}
                        className="lx-sd__video"
                        data-shown={copying ? "" : undefined}
                        src={VIDEO}
                        muted
                        loop
                        playsInline
                        preload="auto"
                        tabIndex={-1}
                      />
                    ) : null
                  ) : (
                    <canvas
                      ref={(node) => {
                        canvases.current[index - 1] = node;
                      }}
                      className="lx-sd__video"
                      data-shown={copying ? "" : undefined}
                    />
                  )}
                  <span className="lx-sd__shade" aria-hidden="true" />
                  <SlotCaption id={slot.id} delayMs={slot.delayMs} rev={slot.rev} near={near} time={time} boost={boost} motion={!reduced && !paused} />
                  {pulse?.index === index ? <span key={pulse.key} className="lx-sd__pulse" aria-hidden="true" /> : null}
                </span>
              </button>
              <div className="lx-sd__label" aria-hidden="true">
                <span className="lx-sd__name-mask">
                  <span key={slot.id} className="lx-sd__name" data-swapped={slot.rev > 0 ? "" : undefined} style={{ "--d": `${slot.delayMs}ms` } as CSSProperties}>
                    {preset?.name ?? slot.id}
                  </span>
                </span>
                <span className="lx-sd__group">{preset?.group}</span>
                <span className="lx-sd__track">
                  {auto && index === oldest ? (
                    <span
                      key={`${slot.id}-${slot.changedAt}`}
                      className="lx-sd__fill"
                      data-running={running ? "" : undefined}
                      style={{ "--auto": `${AUTO_MS}ms` } as CSSProperties}
                      onAnimationEnd={advance}
                    />
                  ) : null}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="lx-sd__bar">
        <ul className="lx-sd__picker" aria-label="Caption styles">
          {presets.map((preset) => (
            <li key={preset.id}>
              <button type="button" className="lx-sd__chip" aria-pressed={shown.has(preset.id)} onClick={() => choose(preset.id)}>
                {preset.name}
              </button>
            </li>
          ))}
        </ul>
        <button type="button" className="lp-btn lp-btn--primary lx-sd__shuffle" onClick={shuffle}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 7h3.5c2.2 0 3.6 1 4.8 2.9l1.4 2.2c1.2 1.9 2.6 2.9 4.8 2.9H21M18 12l3 3-3 3M3 17h3.5c1.4 0 2.5-.4 3.4-1.2M21 7h-3.5c-1.4 0-2.5.4-3.4 1.2M18 4l3 3-3 3" />
          </svg>
          Shuffle
        </button>
      </div>
      <p className="lp-sr" aria-live="polite">
        Showing {names.join(", ")}.
      </p>
    </div>
  );
}

type Layer = { key: number; id: string; delayMs: number; phase: "enter" | "live" | "leave" };

/** Until a painter's first drawing is ready: the phrase at rest, set plainly on the caption line, so no clip shows bare footage. */
const FALLBACK = <span className="lx-sd__fallback">{PHRASE}</span>;

/**
 * One clip's caption with a designed swap: the new preset is mounted hidden,
 * and once its first drawing is ready it rises in out of a soft blur while the
 * old one lifts away and dissolves. A light sweep crosses the clip as it
 * changes. Same clock throughout, so the words never restart.
 */
function SlotCaption({
  id,
  delayMs,
  rev,
  near,
  time,
  boost,
  motion,
}: {
  id: string;
  delayMs: number;
  rev: number;
  near: boolean;
  time: CaptionClock;
  boost: number;
  motion: boolean;
}) {
  const [layers, setLayers] = useState<Layer[]>(() => [{ key: 0, id, delayMs: 0, phase: "live" }]);
  const keyRef = useRef(0);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    setLayers((prior) => {
      const top = prior.at(-1);
      if (top?.id === id) return prior;
      keyRef.current += 1;
      return [...prior, { key: keyRef.current, id, delayMs, phase: "enter" }];
    });
  }, [id, delayMs]);
  useEffect(
    () => () => {
      for (const timer of timers.current) window.clearTimeout(timer);
    },
    [],
  );

  const goLive = useCallback(
    (key: number) => {
      setLayers((prior) => {
        const layer = prior.find((entry) => entry.key === key);
        if (!layer || layer.phase !== "enter") return prior;
        return prior.map((entry) => (entry.key === key ? { ...entry, phase: "live" } : entry.key < key ? { ...entry, phase: "leave" } : entry));
      });
      timers.current.push(
        window.setTimeout(
          () => setLayers((prior) => prior.filter((entry) => entry.key >= key)),
          motion ? 700 + delayMs : 0,
        ),
      );
    },
    [motion, delayMs],
  );

  // A preset whose painter never reports ready (or throws) still takes over.
  useEffect(() => {
    const entering = layers.find((layer) => layer.phase === "enter");
    if (!entering) return;
    const timer = window.setTimeout(() => goLive(entering.key), 1800);
    return () => window.clearTimeout(timer);
  }, [layers, goLive]);

  return (
    <span className="lx-sd__caps" aria-hidden="true">
      {near
        ? layers.map((layer) => (
            <span
              key={layer.key}
              className="lx-sd__cap"
              data-phase={layer.phase}
              data-pending={layer.phase === "live" && layers.some((entry) => entry.phase === "enter") ? "" : undefined}
              style={{ "--d": `${layer.delayMs}ms` } as CSSProperties}>
              <CaptionGuard resetKey={layer.id}>
                <ProductCaptionLazy
                  presetId={layer.id}
                  words={WORDS}
                  time={time}
                  anchorYPct={ANCHOR_Y}
                  boost={boost}
                  stillMs={STILL_MS}
                  fallback={FALLBACK}
                  onReady={() => {
                    if (layer.phase === "enter") timers.current.push(window.setTimeout(() => goLive(layer.key), layer.delayMs));
                  }}
                />
              </CaptionGuard>
            </span>
          ))
        : null}
      {rev > 0 && motion ? <span key={rev} className="lx-sd__sweep" style={{ "--d": `${delayMs}ms` } as CSSProperties} /> : null}
    </span>
  );
}
