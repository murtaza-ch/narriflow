"use client";

import { Captions, ChevronDown, ChevronLeft, ChevronRight, MoveHorizontal, Pause, Play, Proportions } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { useDemoTime } from "../_landing/demo/use-demo";
import { speakWords } from "../_landing/hero/hero-data";
import { Playhead, usePreviewClock } from "./playback";
import { useFrameTransition } from "./use-frame-transition";
import { Wave } from "./wave";
import page from "./page.module.css";
import styles from "./features.module.css";

const shots = [
  ["summit", "A hiker facing snowy peaks", "Above the clouds"],
  ["skate", "A skater above the lip of a bowl", "One more try"],
  ["sound", "A listener wearing headphones at sunset", "Lost in sound"],
] as const;
const lengthMs = 6000;
const duration = lengthMs * shots.length;
const ratios = { "9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1, "16:9": 16 / 9 };
type Ratio = keyof typeof ratios;

export function Features() {
  const root = useRef<HTMLElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const clock = usePreviewClock(root, duration, { loop: true, startMs: 2200 });
  const playing = useDemoTime(clock, () => clock.wanted());
  const index = useDemoTime(clock, (ms) => Math.min(shots.length - 1, Math.floor(ms / lengthMs)));
  const time = useMemo(
    () => ({ get: () => clock.now() % lengthMs, subscribe: (cb: () => void) => clock.subscribe(cb) }),
    [clock],
  );
  const [ratio, setRatio] = useState<Ratio>("9:16");
  useFrameTransition(root, ratio === "9:16");
  const [show, setShow] = useState(true);
  const [focus, setFocus] = useState(50);
  const [, , phrase] = shots[index]!;
  const choose = (i: number) => {
    setFocus(50);
    clock.seek(((i + shots.length) % shots.length) * lengthMs + (playing ? 0 : 1800));
  };
  useEffect(() => {
    function update() {
      if (marker.current) marker.current.style.transform = "translateX(" + (clock.now() / duration) * 100 + "%)";
    }
    update();
    return clock.subscribe(update);
  }, [clock]);
  return (
    <section id="features" ref={root} className={styles.scene} aria-labelledby="features-title">
      <div className={styles.stage} id="reframe">
        <div className={styles.image}>
          {shots.map(([file, alt], i) => (
            <img
              key={file}
              loading="lazy"
              src={"/landing/v2/" + file + ".webp"}
              alt={alt}
              aria-hidden={i !== index}
              width="1500"
              height="1000"
            />
          ))}
          <div
            className={styles.mask}
            data-wide={ratio === "16:9"}
            style={{ "--ratio": ratios[ratio], "--focus": focus / 100 } as CSSProperties}
          >
            <div className={styles.frame}>
              <i />
              <i />
              <i />
              <i />
              <div className={styles.controls}>
                <label>
                  <Proportions size={17} />
                  {ratio}
                  <ChevronDown size={15} />
                  <select aria-label="Crop aspect ratio" value={ratio} onChange={(e) => setRatio(e.target.value as Ratio)}>
                    {Object.keys(ratios).map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <button type="button" aria-pressed={show} onClick={() => setShow(!show)} aria-label="Show captions">
                  <Captions size={20} />
                </button>
              </div>
              {show && (
                <ProductCaptionLazy
                  key={phrase}
                  words={speakWords(phrase, lengthMs, 0, 410, lengthMs)}
                  presetId="editorial"
                  time={time}
                  boost={Math.max(0.7, Math.min(1.56, 0.95 / ratios[ratio]))}
                  anchorYPct={71}
                />
              )}
              <MoveHorizontal className={styles.drag} size={23} />
            </div>
            <input
              type="range"
              aria-label="Horizontal crop position"
              min="0"
              max="100"
              value={focus}
              onChange={(e) => setFocus(e.currentTarget.valueAsNumber)}
            />
          </div>
        </div>
        <div className={styles.copy}>
          <h2 id="features-title">
            Keep the <br />
            subject <em>in frame.</em>
          </h2>
          <p>Narriflow follows the action when a wide shot goes vertical. Drag the frame to choose your own crop.</p>
        </div>
      </div>
      <div className={styles.console}>
        <button
          type="button"
          aria-label={playing ? "Pause framing preview" : "Play framing preview"}
          onClick={() => (playing ? clock.pause() : clock.play())}
        >
          {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
        </button>
        <div className={styles.track}>
          <div className={styles.ruler} aria-hidden="true">
            {["00", "03", "06", "09", "12", "15", "18"].map((t) => (
              <span key={t}>00:{t}</span>
            ))}
          </div>
          <div className={styles.scrub}>
            <Playhead clock={clock} label="Scrub framing preview" />
          </div>
          {shots.map(([file, alt], i) => (
            <button
              type="button"
              key={file}
              aria-pressed={i === index}
              aria-label={"Preview " + alt.toLowerCase()}
              onClick={() => choose(i)}
            >
              <img src={"/landing/v2/" + file + ".webp"} alt="" width="62" height="42" loading="lazy" />
              <Wave bars={100} seed={file} />
            </button>
          ))}
          <div className={styles.marker} ref={marker} />
        </div>
        <div className={styles.step}>
          <button type="button" aria-label="Previous shot" onClick={() => choose(index - 1)}>
            <ChevronLeft size={17} />
          </button>
          <button type="button" aria-label="Next shot" onClick={() => choose(index + 1)}>
            <ChevronRight size={17} />
          </button>
        </div>
      </div>
      <a href="#how" className={page.export}>
        Try automatic framing on a podcast <ChevronDown size={16} />
      </a>
    </section>
  );
}
