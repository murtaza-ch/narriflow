"use client";

import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProductCaptionLazy } from "../../caption/lazy";
import { CaptionGuard } from "../caption-guard";
import { Footage } from "../footage";
import { HERO_CLIPS } from "../hero-data";
import { EASE, fadeTo, gsap, ramp, smooth, useAt } from "../motion";
import type { FeatureContext } from "../stage";
import {
  CLEAN_EMOJIS,
  CLEAN_SCENES,
  CLEAN_TOTAL,
  CLEAN_WORDS,
  cutAt,
  EMOJI_HOLD,
  EMOJI_IDS,
  FILLER_SEC,
  FILLERS,
  SILENCE_SEC,
  SILENCES,
  type Squeeze,
  sourceAt,
} from "./cleanup-data";
import { type BlockFace, CONTROL_H, CleanTimeline, TRACKS_H } from "./cleanup-timeline";
import { EmojiSticker, preloadEmojiArt } from "./emoji-sticker";
import { Icon, type IconName } from "./icons";
import { createPlayClock, type PlayClock } from "./play-clock";
import { boxStyle, Cursor, clickStep, cursorAlong, pointIn, SceneLayer, useInertWall, useSceneBox } from "./scene-kit";
import { sceneOf, setPlace } from "./slot-pose";
import "./cleanup.css";

type RowId = "emojis" | "silences" | "fillers";
type Applied = Record<RowId, boolean>;

const NONE: Applied = { emojis: false, silences: false, fillers: false };
const ALL: Applied = { emojis: true, silences: true, fillers: true };

/** This scene's number in the scene position (`features-section.tsx`). */
const SCENE = 3;
/** The scene shows while the scroll is anywhere between Reframe and Publish; its script runs while it rests. */
const LIVE = (x: number) => x > SCENE - 1 && x < SCENE + 1;
const REST = (x: number) => x === SCENE;
/* Scroll mode, while the scene rests: the demo follows the scroll (`demo`, 0 to 1). Each row is applied at its point;
   the silences close over `CLOSE.silences`, the filler words strike through and then close over `CLOSE.fillers`. */
const APPLY: Record<RowId, number> = { silences: 0.15, fillers: 0.42, emojis: 0.8 };
const CLOSE = { silences: [0.15, 0.33], strike: [0.42, 0.5], fillers: [0.5, 0.68] } as const;

/** The highest-scored clip is the one being edited; the other four stay tucked under it. */
const BIG = HERO_CLIPS.reduce((best, clip, index) => (clip.score > (HERO_CLIPS[best]?.score ?? 0) ? index : best), 0);

/** Where the paused or reduced-motion scene rests: an emoji on screen. */
const REST_MS = ((CLEAN_WORDS[CLEAN_EMOJIS[1]?.word ?? 0]?.start ?? 6) + 0.25) * 1000;

/**
 * Clean up: as the scroll comes from Reframe, the best clip travels to the editor's clip box (`driveDeck`), and the AI
 * tools panel and the Studio's timeline, already holding that clip's scene strips, fade in around it once it is clear
 * of them; all of it follows the scroll. While the scene rests its demo follows the scroll too (`stageDemo`; in blocks
 * mode a script plays it): a drawn
 * cursor applies Speech cleanup's pauses (the silences close), then its filler words (they strike through and close) and Add
 * emojis (Narriflow's own emoji by the words in the big clip's caption). The visitor can apply and undo each row,
 * play, and drag the playhead (pointer, arrow keys); the caption follows it.
 */
export function CleanupPanel({ wall, progress, at, demo, phase, mode, motion, playing }: FeatureContext) {
  const active = phase === "active";
  const scroll = mode === "scroll";
  const pin = scroll ? sceneOf(wall) : null;
  const box = useSceneBox(pin);

  /** Scroll mode: the scene shows (the scroll is somewhere between Reframe and Publish). */
  const present = useAt(scroll ? at : null, LIVE);
  /** Scroll mode: the scene is rendered ahead of its step (once the page is idle) and kept, hidden, so the clip always
      has its place to travel to. */
  const [mounted, setMounted] = useState(false);
  const resting = useAt(scroll ? at : null, REST);
  const [tabsEntered, setTabsEntered] = useState(false);
  /** The scene rests (scroll mode) or stands (blocks mode): its script and its playback may run. */
  const entered = scroll ? resting : tabsEntered;
  const [applied, setApplied] = useState<Applied>(NONE);
  const [squeeze, setSqueeze] = useState<Squeeze>({ silences: 0, fillers: 0 });
  const [strike, setStrike] = useState(0);
  const [pressed, setPressed] = useState<RowId | null>(null);
  const [userPaused, setUserPaused] = useState(false);
  const [clock] = useState<PlayClock>(() => createPlayClock(CLEAN_TOTAL * 1000));

  const sceneRef = useRef<HTMLDivElement>(null);
  const overRef = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const blockRefs = useRef<(HTMLDivElement | null)[]>([]);
  const cursorEl = useRef<HTMLSpanElement | null>(null);
  const bigVideo = useRef<HTMLVideoElement | null>(null);
  const taken = useRef(false);
  /** The script has run (or was cut short and finished) since the scene last reset. */
  const scriptDone = useRef(false);
  const sq = useRef({ silences: 0, fillers: 0, strike: 0 });
  const appliedRef = useRef(applied);
  appliedRef.current = applied;
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  useInertWall(wall, scroll && present);

  useEffect(() => {
    if (!scroll || !wall) return;
    if (present) {
      setMounted(true);
      return;
    }
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(() => setMounted(true), 800);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(() => setMounted(true), { timeout: 1500 });
    return () => window.cancelIdleCallback(idle);
  }, [scroll, wall, present]);

  // The strips' picture is decoded before the clips land on them.
  useEffect(() => {
    const poster = HERO_CLIPS[BIG]?.poster;
    if (!poster) return;
    const img = new window.Image();
    img.src = poster;
    void img.decode().catch(() => {});
  }, []);

  // Emoji art is fetched while the scene is up, before anyone presses Apply.
  useEffect(() => {
    if (active) void preloadEmojiArt(EMOJI_IDS);
  }, [active]);

  /* ---------- Applying and undoing ---------- */

  const paint = useCallback(() => {
    setSqueeze({ silences: sq.current.silences, fillers: sq.current.fillers });
    setStrike(sq.current.strike);
  }, []);

  const setRow = useCallback(
    (id: RowId, on: boolean, animate: boolean) => {
      setApplied((prior) => ({ ...prior, [id]: on }));
      if (id === "emojis") return;
      const state = sq.current;
      if (id === "silences") {
        gsap.killTweensOf(state, "silences");
        if (!animate) {
          state.silences = on ? 1 : 0;
          paint();
        } else gsap.to(state, { silences: on ? 1 : 0, duration: 0.5, ease: EASE, onUpdate: paint });
        return;
      }
      gsap.killTweensOf(state, "fillers,strike");
      if (!animate) {
        state.fillers = on ? 1 : 0;
        state.strike = on ? 1 : 0;
        paint();
        return;
      }
      const tl = gsap.timeline({ onUpdate: paint });
      if (on) {
        tl.to(state, { strike: 1, duration: 0.24, ease: "power2.out", onUpdate: paint });
        tl.to(state, { fillers: 1, duration: 0.5, ease: EASE, onUpdate: paint }, "+=0.18");
      } else {
        tl.to(state, { fillers: 0, duration: 0.5, ease: EASE, onUpdate: paint });
        tl.to(state, { strike: 0, duration: 0.2, ease: "power2.out", onUpdate: paint });
      }
    },
    [paint],
  );

  const setAll = useCallback(
    (next: Applied, animate: boolean) => {
      for (const id of ["emojis", "silences", "fillers"] as const) if (appliedRef.current[id] !== next[id]) setRow(id, next[id], animate);
    },
    [setRow],
  );

  // Playback skips applied cuts.
  useEffect(() => {
    clock.setSkip((ms) => {
      const cut = cutAt(ms / 1000, applied);
      return cut ? cut.end * 1000 : ms;
    });
  }, [clock, applied]);

  /* ---------- Playback ---------- */

  useEffect(() => {
    const visible = scroll || progress.get() > 0;
    clock.setRunning(entered && active && playing && !userPaused && visible);
    if (scroll) return;
    return progress.subscribe(() => clock.setRunning(entered && active && playing && !userPaused && progress.get() > 0));
  }, [clock, entered, active, playing, userPaused, scroll, progress]);

  const videoOfBig = useCallback((): HTMLVideoElement | null => {
    if (scroll) return wall?.clips[BIG]?.el.querySelector("video") ?? null;
    return bigVideo.current;
  }, [scroll, wall]);

  const resumeAfterScrub = useRef(false);
  const onSeekEdited = useCallback(
    (edited: number, scrub: boolean) => {
      if (scrub && !resumeAfterScrub.current && clock.running()) {
        resumeAfterScrub.current = true;
        clock.setRunning(false);
      }
      clock.seek(sourceAt(edited, appliedRef.current) * 1000);
      const video = videoOfBig();
      if (video && Number.isFinite(video.duration) && video.duration > 0) video.currentTime = edited % video.duration;
      if (!scrub && resumeAfterScrub.current) {
        resumeAfterScrub.current = false;
        clock.setRunning(true);
      }
    },
    [clock, videoOfBig],
  );

  const onTogglePlay = useCallback(() => {
    const next = !clock.running();
    setUserPaused(!next);
    clock.setRunning(next && playingRef.current);
  }, [clock]);

  /* ---------- Script and takeover ---------- */

  const script = useRef<gsap.core.Timeline | null>(null);
  const hideCursor = useCallback(() => {
    if (cursorEl.current) {
      gsap.killTweensOf(cursorEl.current);
      gsap.set(cursorEl.current, { opacity: 0 });
    }
  }, []);

  const takeOver = useCallback(() => {
    if (taken.current) return;
    taken.current = true;
    script.current?.kill();
    script.current = null;
    setPressed(null);
    hideCursor();
    // The scroll may have a row part-way closed: it ends closed (or open), as its button says.
    const state = sq.current;
    const rows = appliedRef.current;
    state.silences = rows.silences ? 1 : 0;
    state.fillers = rows.fillers ? 1 : 0;
    state.strike = rows.fillers ? 1 : 0;
    paint();
  }, [hideCursor, paint]);


  useEffect(() => {
    // Blocks mode only: on desktop the demo follows the scroll (`stageDemo`).
    if (scroll || !entered || !active || !playing || taken.current || scriptDone.current) return;
    let tl: gsap.core.Timeline | null = null;
    const rowButton = (id: RowId) => sceneRef.current?.querySelector(`[data-row="${id}"] .hcu-tool__action`) ?? null;
    const start = () => {
      if (tl || taken.current) return;
      if (!scroll && progress.get() === 0) return;
      const root = scroll ? overRef.current : sceneRef.current;
      const cursor = cursorEl.current;
      const panel = panelRef.current;
      if (!root || !cursor || !panel) return;
      const todo = (["silences", "fillers", "emojis"] as const).filter((id) => !appliedRef.current[id]);
      if (todo.length === 0) {
        scriptDone.current = true;
        return;
      }
      const base = root.getBoundingClientRect();
      const from = panel.getBoundingClientRect();
      gsap.set(cursor, { x: from.left - base.left + from.width * 0.35, y: from.bottom - base.top + 40, opacity: 0 });
      tl = gsap.timeline({ delay: 0.6 });
      script.current = tl;
      tl.to(cursor, { opacity: 1, duration: 0.25 });
      const press = (id: RowId) => (down: boolean) => setPressed(down ? id : null);
      // The rows not applied yet, in order (a pass the scroll cut short picks up where it stopped).
      const waits: Record<RowId, string> = { silences: "+=0", fillers: "+=1.1", emojis: "+=1.5" };
      todo.forEach((id, k) => {
        clickStep(tl as gsap.core.Timeline, cursor, root, () => rowButton(id), press(id), () => setRow(id, true, true), k === 0 ? { ms: 800 } : { at: waits[id] });
      });
      tl.to(cursor, { x: "+=60", y: "+=120", opacity: 0, duration: 0.6, ease: EASE }, "+=0.9");
      tl.call(() => {
        script.current = null;
        scriptDone.current = true;
      });
    };
    start();
    const unsubscribe = progress.subscribe(start);
    return () => {
      unsubscribe();
      if (!tl || script.current !== tl) return;
      tl.kill();
      script.current = null;
      setPressed(null);
      hideCursor();
      // Paused mid-script: finish where the script was going. Scrolled away mid-script: it stops where it is (nothing
      // may start once the scene has stopped resting) and picks up when the scene rests again.
      if (!playingRef.current && !taken.current) {
        scriptDone.current = true;
        setAll(ALL, motionRef.current);
      }
    };
  }, [entered, active, playing, scroll, progress, setRow, setAll, hideCursor]);

  // Scroll mode, the scroll moves on: nothing here keeps running on its own clock. A row caught closing ends closed.
  useEffect(() => {
    if (!scroll || resting) return;
    const state = sq.current;
    gsap.killTweensOf(state);
    const rows = appliedRef.current;
    state.silences = rows.silences ? 1 : 0;
    state.fillers = rows.fillers ? 1 : 0;
    state.strike = rows.fillers ? 1 : 0;
    paint();
  }, [scroll, resting, paint]);

  /* ---------- Scroll mode: the scene follows the scroll ---------- */

  // The clip box is where the best clip stands while this scene rests (`driveDeck` moves it there).
  const staged = scroll && Boolean(wall && pin && box) && (mounted || present);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `box` re-registers the place when the frame resizes
  useLayoutEffect(() => {
    if (!staged) return;
    setPlace(SCENE, { el: () => clipRef.current, radius: 16 });
    return () => setPlace(SCENE, null);
  }, [staged, box]);

  // The clip comes across the tools panel to settle beside it (and leaves the same way), so the panel and the timeline
  // show only while it stands within a few px of its box: in over the last tenth of the change from Reframe, gone
  // early in the change to Publish, before the queue fans out or the clip sets off for its post. The scene's own
  // caption comes up once the clip stands in its box and goes before the clip gives way.
  useEffect(() => {
    if (!staged || !at) return;
    const follow = () => {
      const x = at.get();
      const panels = ramp(x, SCENE - 0.1, SCENE - 0.01) * (1 - ramp(x, SCENE, SCENE + 0.16));
      fadeTo(panelRef.current, panels);
      fadeTo(timelineRef.current, panels);
      fadeTo(captionRef.current, ramp(x, SCENE - 0.06, SCENE) * (1 - ramp(x, SCENE, SCENE + 0.08)));
    };
    follow();
    return at.subscribe(follow);
  }, [staged, at]);

  /**
   * Scroll mode, until the visitor takes the scene over: the demo as a function of its progress. Which rows are
   * applied, how far the timeline has closed and where the drawn cursor is all follow from it, so scrolling back
   * undoes each step.
   */
  const stageDemo = useCallback(() => {
    if (!scroll || taken.current || !demo) return;
    const d = demo.get();
    const next: Applied = { silences: d >= APPLY.silences, fillers: d >= APPLY.fillers, emojis: d >= APPLY.emojis };
    const now = appliedRef.current;
    if (next.silences !== now.silences || next.fillers !== now.fillers || next.emojis !== now.emojis) {
      appliedRef.current = next;
      setApplied(next);
    }
    const state = sq.current;
    const silences = smooth(ramp(d, CLOSE.silences[0], CLOSE.silences[1]));
    const strike = ramp(d, CLOSE.strike[0], CLOSE.strike[1]);
    const fillers = smooth(ramp(d, CLOSE.fillers[0], CLOSE.fillers[1]));
    if (state.silences !== silences || state.strike !== strike || state.fillers !== fillers) {
      gsap.killTweensOf(state);
      Object.assign(state, { silences, strike, fillers });
      paint();
    }
    // The button shows pressed just before its row applies.
    const near = (point: number) => d >= point - 0.025 && d < point + 0.01;
    setPressed(near(APPLY.silences) ? "silences" : near(APPLY.fillers) ? "fillers" : near(APPLY.emojis) ? "emojis" : null);
    const root = overRef.current;
    const panel = panelRef.current;
    if (!root || !panel) return;
    const button = (id: RowId) => pointIn(root, sceneRef.current?.querySelector(`[data-row="${id}"] .hcu-tool__action`) ?? null, 0.55, 0.6);
    const [a, b, c] = [button("silences"), button("fillers"), button("emojis")];
    const start = pointIn(root, panel, 0.35, 1.08);
    cursorAlong(cursorEl.current, d, [
      { at: 0.03, ...start },
      { at: APPLY.silences, ...a },
      { at: 0.3, ...a },
      { at: APPLY.fillers, ...b },
      { at: 0.66, ...b },
      { at: APPLY.emojis, ...c },
      { at: 0.88, ...c },
      { at: 0.97, x: c.x + 60, y: c.y + 120 },
    ]);
  }, [scroll, demo, paint]);

  useEffect(() => {
    if (!staged || !demo) return;
    stageDemo();
    return demo.subscribe(stageDemo);
  }, [staged, demo, stageDemo]);

  // Out of view: back to its starting state, so the next visit only has to show it. Done once the page is idle (the
  // timeline re-renders): the scroll that just left is usually still moving.
  useEffect(() => {
    if (!scroll || present) return;
    const reset = () => {
      scriptDone.current = false;
      // The rows are the scroll's (`stageDemo`); only the playhead goes back.
      if (!taken.current) clock.seek(playingRef.current ? 0 : REST_MS);
    };
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(reset, 400);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(reset, { timeout: 1500 });
    return () => window.cancelIdleCallback(idle);
  }, [scroll, present, clock]);

  /* ---------- Tabs mode: the scene stands alone ---------- */

  useEffect(() => {
    if (!active || scroll) return;
    if (!taken.current) {
      setAll(playingRef.current ? NONE : ALL, false);
      clock.seek(playingRef.current ? 0 : REST_MS);
    }
    setTabsEntered(true);
    return () => {
      setTabsEntered(false);
      script.current?.kill();
      script.current = null;
    };
  }, [active, scroll, clock, setAll]);

  /* ---------- Render ---------- */

  // One clip's timeline: every scene block is a strip of the big clip.
  const faces: BlockFace[] = useMemo(() => CLEAN_SCENES.map(() => ({ poster: HERO_CLIPS[BIG]?.poster ?? "" })), []);

  const words = useMemo(
    () => CLEAN_WORDS.filter((word) => !(applied.fillers && word.filler)).map((word) => ({ text: word.text, startMs: Math.round(word.start * 1000), endMs: Math.round(word.end * 1000) })),
    [applied.fillers],
  );

  // Paused or reduced motion: the painter draws a still, at the playhead (scrubbing still moves it).
  const [stillMs, setStillMs] = useState(REST_MS);
  useEffect(() => {
    if (playing) return;
    const sync = () => setStillMs(Math.round(clock.get()));
    sync();
    return clock.subscribe(sync);
  }, [clock, playing]);

  const bigClip = HERO_CLIPS[BIG];
  const caption = bigClip ? (
    <div ref={captionRef} className="hcu__caption" data-in={entered || scroll ? "" : undefined}>
      <CaptionGuard resetKey={bigClip.presetId}>
        <ProductCaptionLazy presetId={bigClip.presetId} words={words} time={clock} stillMs={stillMs} anchorYPct={bigClip.anchorYPct} boost={1.9} />
      </CaptionGuard>
      <EmojiOverlay clock={clock} on={applied.emojis} />
    </div>
  ) : null;

  const tools = (
    <AiTools
      panelRef={panelRef}
      applied={applied}
      pressed={pressed}
      onToggle={(id) => {
        takeOver();
        setRow(id, !appliedRef.current[id], motionRef.current);
      }}
    />
  );

  const timeline = (
    <div ref={timelineRef} className="hcu__timeline">
      <CleanTimeline
        squeeze={squeeze}
        strike={strike}
        clock={clock}
        faces={faces}
        blockRefs={blockRefs}
        blocksShown={scroll ? present : entered}
        onSeekEdited={onSeekEdited}
        onTogglePlay={onTogglePlay}
      />
    </div>
  );

  const setCursor = (node: HTMLSpanElement | null) => {
    cursorEl.current = node;
  };

  if (!scroll) {
    if (!active || !bigClip) return null;
    return (
      <div ref={sceneRef} className="hcu hcu--tabs" onPointerDownCapture={takeOver} onKeyDownCapture={takeOver}>
        <div className="hcu__upper">
          <div ref={clipRef} className="hcu__clip hcu__clip--own">
            <Footage poster={bigClip.poster} video={bigClip.video} alt={bigClip.alt} playing={playing} sizes="300px" videoRef={bigVideo} />
            {caption}
          </div>
          {tools}
        </div>
        {timeline}
        <Cursor cursorRef={setCursor} />
      </div>
    );
  }

  if ((!present && !mounted) || !pin || !box) return null;
  const placed = present ? boxStyle(box) : { ...boxStyle(box), visibility: "hidden" as const };
  return (
    <>
      <SceneLayer pin={pin} z="under">
        <div ref={sceneRef} className="hk-scene hcu" style={placed} onPointerDownCapture={takeOver} onKeyDownCapture={takeOver}>
          <div className="hcu__upper">
            <div ref={clipRef} className="hcu__clip" />
            {tools}
          </div>
          {timeline}
        </div>
      </SceneLayer>
      <SceneLayer pin={pin} z="over" interactive={false}>
        <div ref={overRef} className="hk-scene hcu hcu--over" style={placed} aria-hidden="true">
          <div className="hcu__upper">
            <div className="hcu__clip">{caption}</div>
            <div className="hcu-tools hcu-tools--space" />
          </div>
          <div className="hcu__timeline" style={{ height: CONTROL_H + TRACKS_H }} />
          <Cursor cursorRef={setCursor} />
        </div>
      </SceneLayer>
    </>
  );
}

/* ---------- The AI tools panel (tool-panels/ai-tools-panel.tsx) ---------- */

type ToolRow = { id: RowId | "reframe" | "censor"; icon: IconName; title: string; description: string; open?: string };

function toolRows(applied: Applied): ToolRow[] {
  const silences = SILENCES.length;
  const fillers = FILLERS.length;
  return [
    {
      id: "emojis",
      icon: "smile",
      title: "Add emojis",
      description: applied.emojis ? `${CLEAN_EMOJIS.length} emojis` : "AI adds emojis that match what is said",
    },
    {
      id: "silences",
      icon: "audioLines",
      title: "Speech cleanup · Pauses",
      description: applied.silences ? `Removed ${silences} pauses, ${SILENCE_SEC.toFixed(1)} s shorter` : `${silences} pauses, ${SILENCE_SEC.toFixed(1)} s shorter`,
    },
    {
      id: "fillers",
      icon: "messageOff",
      title: "Speech cleanup · Filler words",
      description: applied.fillers ? `Removed ${fillers} filler words, ${FILLER_SEC.toFixed(1)} s shorter` : `${fillers} filler words, ${FILLER_SEC.toFixed(1)} s shorter`,
    },
    { id: "reframe", icon: "scanFace", title: "Auto reframe", description: "Keep the speaker in frame", open: "On" },
    { id: "censor", icon: "shieldCheck", title: "Auto-censor", description: "No sensitive words found", open: "" },
  ];
}

function AiTools({
  panelRef,
  applied,
  pressed,
  onToggle,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  applied: Applied;
  pressed: RowId | null;
  onToggle(id: RowId): void;
}) {
  return (
    <div ref={panelRef} className="hcu-tools">
      <div className="hcu-tools__head">
        <span className="hcu-tools__title">AI tools</span>
        <span className="hcu-tools__close" aria-hidden="true">
          <Icon name="x" size={18} />
        </span>
      </div>
      <ul className="hcu-tools__list" aria-label="AI tools">
        {toolRows(applied).map((row) => {
          const actionable = row.id === "emojis" || row.id === "silences" || row.id === "fillers";
          const on = actionable ? applied[row.id as RowId] : false;
          return (
            <li key={row.id} className="hcu-tool" data-row={row.id}>
              <span className="hcu-tool__text">
                <span className="hcu-tool__icon">
                  <Icon name={row.icon} size={19} />
                </span>
                <span className="hcu-tool__title">{row.title}</span>
                <span className="hcu-tool__desc" key={row.description}>
                  {row.description}
                </span>
              </span>
              {actionable ? (
                <button
                  type="button"
                  className="hcu-tool__action"
                  data-pressed={pressed === row.id ? "" : undefined}
                  data-on={on ? "" : undefined}
                  aria-label={on ? `Undo ${row.title.toLowerCase()}` : row.title}
                  onClick={() => onToggle(row.id as RowId)}
                >
                  {on ? "Undo" : "Apply"}
                </button>
              ) : (
                <span className="hcu-tool__open" aria-hidden="true">
                  {row.open ? <span>{row.open}</span> : null}
                  <Icon name="chevronRight" size={18} />
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- Emojis by the caption ---------- */

const EMOJI_TIMES = CLEAN_EMOJIS.map((emoji) => ({ id: emoji.id, start: CLEAN_WORDS[emoji.word]?.start ?? 0, key: emoji.word }));

/** Shows the emoji of the word being spoken (held `EMOJI_HOLD` s), above the caption, as the Emoji Layer places it. */
function EmojiOverlay({ clock, on }: { clock: PlayClock; on: boolean }) {
  const [current, setCurrent] = useState<{ id: string; key: number } | null>(null);
  useEffect(() => {
    if (!on) {
      setCurrent(null);
      return;
    }
    const pick = () => {
      const t = clock.get() / 1000;
      let found: { id: string; key: number } | null = null;
      for (const emoji of EMOJI_TIMES) if (t >= emoji.start && t < emoji.start + EMOJI_HOLD) found = { id: emoji.id, key: emoji.key };
      setCurrent((prior) => (prior?.key === found?.key ? prior : found));
    };
    pick();
    return clock.subscribe(pick);
  }, [clock, on]);
  if (!current) return null;
  return (
    <span key={current.key} className="hcu__emoji">
      <EmojiSticker id={current.id} />
    </span>
  );
}
