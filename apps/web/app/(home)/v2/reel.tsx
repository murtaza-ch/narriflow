"use client";

import { ArrowLeft, ArrowRight, Check, Pause, Pencil, Play, RotateCcw } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { useReducedMotion } from "../_landing/demo/hooks";
import { MediaWell } from "../_landing/demo/media-well";
import { useDemoTime } from "../_landing/demo/use-demo";
import { speakWords } from "../_landing/hero/hero-data";
import { CaptionGuard } from "../_landing/studio/caption-guard";
import { Playhead, usePreviewClock } from "./playback";
import { Ribbon } from "./ribbon";
import styles from "./reel.module.css";

const clips = [
  ["studio-conversation-left", "A podcast host at a red microphone", "One email changed it", "headline"],
  ["street-vlog", "A vlogger filming in the street", "Make it yours", "boom"],
  ["kitchen-intro", "A cook unpacking ingredients", "Dinner in ten", "marker"],
  ["terracotta-story", "A creator with a terracotta backdrop", "Start small", "editorial"],
  ["gold-mic", "A producer in a recording booth", "Trust your ears", "editorial"],
] as const;

export function Reel({ children }: { children: ReactNode }) {
  const stage = useRef<HTMLFieldSetElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [captions, setCaptions] = useState<string[]>(() => clips.map((c) => c[2]));
  const reduced = useReducedMotion();
  const clock = usePreviewClock(stage, 8_000, { loop: true, autoplay: !reduced });
  const captionTime = useMemo(
    () => ({ get: () => clock.now() % 4000, subscribe: (cb: () => void) => clock.subscribe(cb) }),
    [clock],
  );
  const playing = useDemoTime(clock, () => clock.wanted());
  const choose = (i: number) => {
    setIndex((i + clips.length) % clips.length);
    clock.seek(0);
    setEditing(false);
  };
  const edit = (text: string) => setCaptions(captions.map((c, i) => (i === index ? text : c)));

  return (
    <section className={styles.hero} id="hero" aria-labelledby="hero-title">
      {children}
      <fieldset className={styles.stage} ref={stage} aria-label="Sample clips with editable captions">
        <Ribbon />
        <div className={styles.prints}>
          {clips.map(([file, alt, sample, preset], i) => {
            const offset = ((i - index + clips.length + 2) % clips.length) - 2;
            const active = offset === 0;
            const phrase = captions[i]?.trim() || sample;
            return (
              <div className={styles.slot} key={file} data-slot={offset} inert={Math.abs(offset) > 1}>
                <div className={styles.print}>
                  <MediaWell
                    className={styles.video}
                    ratio="9 / 16"
                    src={"/landing/v6/" + file + ".webp"}
                    video={active ? "/landing/v6/" + file + ".mp4" : undefined}
                    priority={i === 0 || i === 1 || i === clips.length - 1}
                    sizes="(max-width: 700px) 50vw, 260px"
                    alt={alt}
                    time={active ? clock : undefined}
                  >
                    {Math.abs(offset) < 2 && (
                      <CaptionGuard key={phrase} resetKey={preset} fallback={phrase}>
                        <ProductCaptionLazy
                          key={phrase}
                          words={speakWords(phrase, 4100, 0, Math.min(230, 3000 / phrase.split(/\s+/).length), 4100)}
                          presetId={preset}
                          time={active && !editing ? captionTime : 2200}
                          loopMs={4100}
                          boost={1.6}
                          anchorYPct={71}
                          fallback={<b>{phrase}</b>}
                        />
                      </CaptionGuard>
                    )}
                    {active ? (
                      <div className={styles.control}>
                        <button
                          type="button"
                          aria-label={playing ? "Pause sample" : "Play sample"}
                          onClick={() => (playing ? clock.pause() : clock.play())}
                        >
                          {playing ? <Pause fill="currentColor" size={14} /> : <Play fill="currentColor" size={14} />}
                        </button>
                        <Playhead clock={clock} label="Sample position in seconds" />
                        <button
                          type="button"
                          aria-label="Edit caption"
                          aria-expanded={editing}
                          onClick={() => {
                            setEditing(!editing);
                            if (!editing) requestAnimationFrame(() => input.current?.select());
                          }}
                        >
                          <Pencil size={15} />
                        </button>
                      </div>
                    ) : (
                      <button
                        className={styles.select}
                        type="button"
                        aria-label={"Preview " + sample}
                        onClick={() => choose(i)}
                      />
                    )}
                  </MediaWell>
                </div>
              </div>
            );
          })}
        </div>
      </fieldset>
      <div className={styles.transport}>
        {editing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setEditing(false);
            }}
          >
            <input
              aria-label="Clip caption"
              ref={input}
              maxLength={30}
              value={captions[index]}
              placeholder={clips[index]![2]}
              onChange={(e) => edit(e.target.value)}
            />
            <button type="button" onClick={() => edit(clips[index]![2])} aria-label="Reset caption">
              <RotateCcw size={16} />
            </button>
            <button type="submit" aria-label="Done editing">
              <Check size={18} />
            </button>
          </form>
        ) : (
          <>
            <button type="button" aria-label="Previous sample clip" onClick={() => choose(index - 1)}>
              <ArrowLeft size={18} />
            </button>
            <span aria-live="polite">
              Sample clips{" "}
              <span>
                {index + 1} / {clips.length}
              </span>
            </span>
            <button type="button" aria-label="Next sample clip" onClick={() => choose(index + 1)}>
              <ArrowRight size={18} />
            </button>
          </>
        )}
      </div>
    </section>
  );
}
