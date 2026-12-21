"use client";

import { ArrowLeft, ArrowRight, PencilLine, RotateCcw, Pause, Play, ChevronDown } from "lucide-react";
import { type CSSProperties, useDeferredValue, useRef, useState } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { useInView, useReducedMotion } from "../_landing/demo/hooks";
import { MediaWell } from "../_landing/demo/media-well";
import { speakWords } from "../_landing/hero/hero-data";
import { GALLERY_CLIP_SECONDS, GALLERY_TILES } from "../_landing/sections/gallery-tiles";
import { CaptionGuard } from "../_landing/studio/caption-guard";
import type { StudioPreset } from "../_landing/studio/model";
import { useAutoplayAvailable, usePreviewClock } from "./playback";
import page from "./page.module.css";
import styles from "./examples.module.css";

const scenes = [
  "orbit/warm-podcast-p",
  "street-vlog",
  "orbit/livestream-p",
  "teacher",
  "floral-story",
  "kitchen-intro",
  "orbit/interview-p",
  "terracotta-story",
  "gold-mic",
  "orbit/webinar-p",
];

export function CaptionLab({ presets, count }: { presets: StudioPreset[]; count: number }) {
  const [index, select] = useState(0);
  const touch = useRef<number | null>(null);
  function move(step: number) {
    setSample(null);
    select((index + step + presets.length) % presets.length);
  }
  const [text, setText] = useState("");
  const [paused, setPaused] = useState(false);

  const [sample, setSample] = useState<string | null>(null);
  const phrase = useDeferredValue(text.trim() || "Turn it up");
  const available = useAutoplayAvailable();
  const stopped = paused || !available;
  const reduced = useReducedMotion();
  const lab = useRef<HTMLDivElement>(null);
  const near = useInView(lab, "380px", { once: true });
  const words = speakWords(phrase, 3600, 0, Math.min(260, 2500 / phrase.split(/\s+/).length), 3600);
  return (
    <section id="styles" className={page.section} aria-labelledby="styles-title">
      <div className={styles.lab} id="caption-lab" ref={lab}>
        <div className={styles.intro}>
          <h2 id="styles-title">
            Captions in <em>motion.</em>
          </h2>
          <p>Type a line. Try ten of {count} styles on real footage.</p>
        </div>
        <div id="caption-slot" className={styles.slot}>
          <div
            className={styles.stage}
            id="captions"
            onTouchStart={(e) => {
              touch.current = e.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(e) => {
              if (touch.current !== null) {
                const delta = e.changedTouches[0]!.clientX - touch.current;
                if (Math.abs(delta) > 48) move(delta > 0 ? -1 : 1);
              }
              touch.current = null;
            }}
          >
            {presets.map((preset, i) => {
              const distance = (i - index + presets.length) % presets.length;
              const step = distance > presets.length / 2 ? distance - presets.length : distance;
              if (Math.abs(step) > 2) return null;
              const center = step === 0;
              const src = "/landing/v6/" + scenes[i];
              return (
                <div
                  key={preset.id}
                  className={styles.print}
                  data-distance={Math.abs(step)}
                  style={{ "--step": step } as CSSProperties}
                >
                  <MediaWell
                    className={styles.clip}
                    ratio="9 / 16"
                    src={src + ".webp"}
                    video={center ? src + ".mp4" : undefined}
                    playing={!stopped && center}
                    alt=""
                    sizes="(max-width: 650px) 65vw, 25vw"
                  >
                    {near && (
                      <CaptionGuard key={preset.id + phrase} resetKey={preset.id} fallback={phrase}>
                        <ProductCaptionLazy
                          words={words}
                          presetId={preset.id}
                          fallback={<span className={styles.fallback}>{phrase}</span>}
                          playing={!stopped && center && !reduced}
                          time={!center || stopped || reduced ? 2600 : undefined}
                          loopMs={3600}
                          boost={1.72}
                          anchorYPct={68}
                        />
                      </CaptionGuard>
                    )}
                  </MediaWell>
                  <button
                    type="button"
                    tabIndex={center ? 0 : -1}
                    aria-label={
                      center ? (reduced ? preset.name : stopped ? "Play style" : "Pause style") : "Try " + preset.name
                    }
                    disabled={center && reduced}
                    onClick={() => {
                      if (center) {
                        setSample(null);
                        setPaused(!stopped);
                      } else move(step);
                    }}
                  >
                    <span>{preset.name}</span>
                    {center &&
                      !reduced &&
                      (stopped ? <Play size={16} fill="currentColor" /> : <Pause size={16} fill="currentColor" />)}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
        <div className={styles.controls}>
          <button type="button" aria-label="Previous style" onClick={() => move(-1)}>
            <ArrowLeft size={20} />
          </button>
          <div className={styles.entry}>
            <label>
              <PencilLine size={17} />
              <input
                aria-label="Sample caption"
                placeholder="Turn it up"
                maxLength={32}
                value={text}
                onChange={(e) => {
                  setSample(null);
                  setText(e.target.value);
                }}
              />
            </label>
            <button type="button" disabled={!text} aria-label="Reset example text" onClick={() => setText("")}>
              <RotateCcw size={16} />
            </button>
          </div>

          <button type="button" aria-label="Next style" onClick={() => move(1)}>
            <ArrowRight size={20} />
          </button>
        </div>
        <div className={styles.dots}>
          {presets.map((p, i) => (
            <button
              key={p.id}
              type="button"
              title={p.name}
              aria-label={"Select " + p.name}
              aria-pressed={i === index}
              onClick={() => move(i - index)}
            />
          ))}
        </div>
      </div>
      <details
        className={styles.more}
        onToggle={(e) => {
          if (!e.currentTarget.open) setSample(null);
        }}
      >
        <summary>
          View {ordered.length} captioned exports <ChevronDown size={17} />
        </summary>
        <Gallery selected={sample} onSelect={setSample} />
      </details>
    </section>
  );
}

const ordered = [...GALLERY_TILES].sort((a, b) => a.start - b.start);
function Gallery({ selected, onSelect }: { selected: string | null; onSelect: (id: string | null) => void }) {
  const track = useRef<HTMLDivElement>(null);
  const clock = usePreviewClock(track, GALLERY_CLIP_SECONDS * 1000, {
    loop: true,
    autoplay: selected !== null,
    selected: selected !== null,
  });
  const reduced = useReducedMotion();
  function slide(dir: number) {
    const node = track.current;
    if (!node) return;
    const edge = node.scrollWidth - node.clientWidth;
    const left =
      dir > 0 && node.scrollLeft >= edge - 3
        ? 0
        : dir < 0 && node.scrollLeft < 3
          ? edge
          : node.scrollLeft + dir * node.clientWidth * 0.68;
    node.scrollTo({ left, behavior: reduced ? "instant" : "smooth" });
  }
  return (
    <div className={styles.gallery}>
      <div className={styles.head}>
        <h3>Preview a finished clip</h3>

        <button type="button" aria-label="Previous caption samples" onClick={() => slide(-1)}>
          <ArrowLeft size={20} />
        </button>
        <button type="button" aria-label="Next caption samples" onClick={() => slide(1)}>
          <ArrowRight size={20} />
        </button>
      </div>
      <div
        className={styles.track}
        ref={track}
        onScroll={(e) => {
          const rail = e.currentTarget;
          rail.dataset.end = String(rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 3);
          if (!selected) return;
          const sample = rail.querySelector('button[aria-pressed="true"]')?.getBoundingClientRect();
          const bounds = rail.getBoundingClientRect();
          if (sample && (sample.right <= bounds.left || sample.left >= bounds.right)) onSelect(null);
        }}
      >
        {ordered.map((tile) => {
          const playing = selected === tile.id;
          const src = "/landing/v6/gallery/" + tile.id;
          return (
            <button
              type="button"
              key={tile.id}
              aria-pressed={playing}
              aria-label={"Preview " + tile.preset + " in " + tile.aspect}
              onClick={() => {
                clock.seek(0);
                onSelect(playing ? null : tile.id);
              }}
            >
              <MediaWell
                className={styles.tile}
                ratio={tile.aspect.replace(":", " / ")}
                src={src + ".webp"}
                alt={tile.alt}
                video={playing ? src + ".mp4" : undefined}
                time={playing ? clock : undefined}
              >
                <span className={styles.glyph}>
                  {playing ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
                </span>
              </MediaWell>
              <span>
                {tile.preset}
                <small>{tile.aspect}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
