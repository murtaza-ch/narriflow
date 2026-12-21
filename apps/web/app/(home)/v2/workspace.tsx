"use client";

import { Captions, ChevronDown, Columns2, Rows2, MoveHorizontal, Pause, Play, ScanFace } from "lucide-react";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { useReducedMotion } from "../_landing/demo/hooks";
import { MediaWell } from "../_landing/demo/media-well";
import { useDemoTime } from "../_landing/demo/use-demo";
import { FRAME_H, FRAME_TOP, FRAME_W, HOME_X, speakerAt } from "../_landing/hero/features/reframe-layouts";
import { HERO_CLIPS, SOURCE, speakWords } from "../_landing/hero/hero-data";
import { PLAN, PLATFORMS, WEEK } from "../_landing/hero/features/publish-data";
import { CaptionGuard } from "../_landing/studio/caption-guard";

import { Playhead, usePreviewClock } from "./playback";
import { Wave } from "./wave";

import styles from "./workspace.module.css";

// The illustrative episode has five moments, each represented by four seconds
// of the local, silent 20s excerpt. Source timecodes belong to the episode.
const span = 4000;
const duration = span * HERO_CLIPS.length;
const sorts = { score: "Virality score", hook: "Hook strength", durationSec: "Duration", startSec: "Timeline order" };
type Sort = keyof typeof sorts;
const moments = HERO_CLIPS.map((clip, index) => ({ clip, index }));

const positions = [HOME_X.left, HOME_X.right] as const;

export function Workspace() {
  const root = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const clock = usePreviewClock(root, duration, { loop: true, autoplay: !reduced, startMs: span * 2 + 1150 });
  const [pin, setPin] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [layout, setLayout] = useState<"auto" | "both" | "stacked">("auto");
  const [sort, setSort] = useState<Sort>("startSec");
  const [days, setDays] = useState(() => PLAN.map((post) => post.day - 1));
  const sorted = [...moments].sort((a, b) =>
    sort === "startSec" ? a.clip.startSec - b.clip.startSec : b.clip[sort] - a.clip[sort],
  );
  const [captions, setCaptions] = useState(true);
  const playing = useDemoTime(clock, () => clock.wanted());
  const index = useDemoTime(clock, (ms) => Math.min(HERO_CLIPS.length - 1, Math.floor(ms / span)));
  const follows = useDemoTime(clock, (ms) => (speakerAt(ms / 1000) === "left" ? 0 : 1));
  const current = pin ?? follows;
  const x = drag ?? positions[current]!;
  const clip = HERO_CLIPS[index]!;
  const phrase = clip.shortTitle;
  const time = useMemo(() => ({ get: () => clock.now() % span, subscribe: (cb: () => void) => clock.subscribe(cb) }), [clock]);
  const words = speakWords(phrase, span, 0, Math.min(245, 2600 / phrase.split(/\s+/).length), span);
  const progress = useRef<HTMLSpanElement>(null);
  const week = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function update() {
      const ms = Math.min(span, Math.max(0, clock.now() - index * span));
      if (progress.current) progress.current.style.transform = "translateX(" + (ms / span) * 100 + "%)";
    }
    update();
    return clock.subscribe(update);
  }, [clock, index]);

  const selectedPosition = sorted.findIndex((moment) => moment.index === index);
  useEffect(() => {
    const list = week.current;
    const selected = list?.children[selectedPosition];
    if (
      !list ||
      !(selected instanceof HTMLElement) ||
      list.scrollWidth <= list.clientWidth ||
      list.contains(document.activeElement)
    )
      return;
    list.scrollTo({
      left: selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2,
      behavior: reduced ? "instant" : "smooth",
    });
  }, [selectedPosition, reduced]);

  function inspect(i: number) {
    setPin(null);
    setLayout(HERO_CLIPS[i]?.poster.includes("stacked") ? "stacked" : "auto");
    clock.seek(i * span + 800);
    clock.pause();
    const preview = root.current;
    if (preview && preview.getBoundingClientRect().top < -innerHeight * 0.24) {
      preview.scrollIntoView({ behavior: reduced ? "instant" : "smooth", block: "center" });
    }
  }

  const renderLine = () =>
    captions && (
      <CaptionGuard resetKey={clip.presetId} fallback={phrase}>
        <ProductCaptionLazy
          presetId={clip.presetId}
          words={words}
          time={time}
          boost={1.42}
          anchorYPct={layout === "stacked" ? 50 : 71}
        />
      </CaptionGuard>
    );

  return (
    <div className={styles.work} id="clips">
      <div ref={root}>
        <div className={styles.screen} data-side={current === 0 ? "right" : "left"} data-layout={layout}>
          {layout === "stacked" ? (
            <div className={styles.stacked}>
              <MediaWell
                key="stacked"
                className={styles.output}
                src="/landing/v6/studio-stacked.webp"
                video="/landing/v6/studio-stacked.mp4"
                alt="Both podcast hosts stacked in a vertical video"
                time={clock}
                ratio="9 / 16"
              >
                {renderLine()}
              </MediaWell>
            </div>
          ) : (
            <MediaWell
              key="wide"
              className={styles.source}
              src={SOURCE.poster}
              video={SOURCE.video}
              alt={SOURCE.alt}
              time={clock}
              ratio="16 / 9"
              sizes="(max-width: 700px) 140vw, 100vw"
            >
              <div
                className={styles.matte}
                data-drag={drag !== null}
                style={
                  {
                    "--x": x * 100 + "%",
                    "--w": FRAME_W * 100 + "%",
                    "--y": FRAME_TOP * 100 + "%",
                    "--h": FRAME_H * 100 + "%",
                  } as CSSProperties
                }
              >
                {layout === "both" ? (
                  <div className={styles.duo}>
                    {positions.map((pos, i) => (
                      <div className={styles.crop} key={pos} style={{ left: pos * 100 + "%" }}>
                        {i === current && renderLine()}
                      </div>
                    ))}
                  </div>
                ) : (
                  <>
                    <div className={styles.crop}>
                      {renderLine()}
                      <span className={styles.grip}>
                        <MoveHorizontal size={16} />
                      </span>
                    </div>
                    <input
                      aria-label="Frame position between podcast hosts"
                      aria-valuetext={drag !== null ? "Moving frame" : current === 0 ? "Left speaker" : "Right speaker"}
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={Math.round(((x - HOME_X.left) / (HOME_X.right - HOME_X.left)) * 100)}
                      onChange={(e) => setDrag(HOME_X.left + ((HOME_X.right - HOME_X.left) * e.target.valueAsNumber) / 100)}
                      onPointerUp={(e) => {
                        setPin(e.currentTarget.valueAsNumber < 50 ? 0 : 1);
                        setDrag(null);
                      }}
                      onPointerCancel={() => setDrag(null)}
                      onBlur={() => setDrag(null)}
                      onKeyDown={(e) => {
                        if (["ArrowLeft", "ArrowDown", "Home", "ArrowRight", "ArrowUp", "End"].includes(e.key)) {
                          e.preventDefault();
                          setPin(["ArrowLeft", "ArrowDown", "Home"].includes(e.key) ? 0 : 1);
                        }
                      }}
                    />
                  </>
                )}
              </div>
            </MediaWell>
          )}
          <div className={styles.summary}>
            <div className={styles.score}>
              <b>{clip.score}</b> Virality score
            </div>
            <h3>{clip.title}</h3>
            <span>
              {clip.range} · {clip.durationSec}s
            </span>
          </div>
        </div>
        <div className={styles.tools}>
          <button
            type="button"
            className={styles.play}
            aria-label={playing ? "Pause podcast" : "Play podcast"}
            onClick={() => (playing ? clock.pause() : clock.play())}
          >
            {playing ? <Pause fill="currentColor" size={15} /> : <Play fill="currentColor" size={15} />}
          </button>
          <div className={styles.seek}>
            <Playhead clock={clock} label="Seek through the 20 second podcast sample" />
          </div>
          <div className={styles.options}>
            <button
              type="button"
              aria-pressed={pin === null && layout === "auto"}
              onClick={() => {
                setPin(null);
                setLayout("auto");
              }}
            >
              <ScanFace /> Auto frame
            </button>
            <button
              type="button"
              aria-pressed={layout === "both"}
              onClick={() => setLayout(layout === "both" ? "auto" : "both")}
            >
              <Columns2 /> Both hosts
            </button>
            <button
              type="button"
              aria-pressed={layout === "stacked"}
              onClick={() => setLayout(layout === "stacked" ? "auto" : "stacked")}
            >
              <Rows2 /> Stacked
            </button>
            <button type="button" aria-pressed={captions} onClick={() => setCaptions(!captions)}>
              <Captions /> Captions
            </button>
          </div>
        </div>
        <fieldset className={styles.queue} id="publish" aria-label="Sample schedule">
          <div className={styles.legend}>
            <span>{SOURCE.length} episode · 20s silent sample</span>
            <label>
              {sorts[sort]} <ChevronDown size={15} />
              <select aria-label="Sort clips by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                {Object.entries(sorts).map(([key, title]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div ref={week} className={styles.week} onPointerDown={() => clock.pause()}>
            {sorted.map(({ clip: item, index: i }) => {
              const { platform, time } = PLAN[i]!;
              const day = days[i]!;
              const value =
                sort === "durationSec" ? item.durationSec + "s" : sort === "startSec" ? item.range.split(" ")[0] : item[sort];
              return (
                <div key={item.id} className={styles.post}>
                  <button
                    type="button"
                    onClick={() => inspect(i)}
                    aria-pressed={i === index}
                    aria-label={item.title + ", " + sorts[sort] + " " + value}
                  >
                    <span className={styles.stamp}>
                      <span>{String(i + 1).padStart(2, "0")}</span>
                      {sort === "startSec" ? value : sorts[sort] + " " + value}
                    </span>
                    <span className={styles.segment}>
                      <Wave seed={item.id} bars={65} />
                      {i === index && <span ref={progress} className={styles.indicator} />}
                    </span>
                    <span className={styles.title}>{item.shortTitle}</span>
                  </button>
                  <label>
                    <img
                      src={"/images/social/" + platform + (platform === "tiktok" || platform === "x" ? "-dark" : "") + ".svg"}
                      width="15"
                      height="15"
                      alt={PLATFORMS[platform].name}
                    />
                    {WEEK[day]!.short} · {time}
                    <ChevronDown size={14} />
                    <select
                      aria-label={"Schedule " + item.shortTitle}
                      value={day}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setDays(days.map((d, j) => (j === i ? next : d)));
                      }}
                    >
                      {WEEK.map(({ long }, d) => (
                        <option key={long} value={d}>
                          {long} · {time}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
          </div>
        </fieldset>
      </div>
    </div>
  );
}
