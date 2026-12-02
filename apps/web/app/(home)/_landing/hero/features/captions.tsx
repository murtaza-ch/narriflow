"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import { ProductCaptionLazy } from "../../caption/lazy";
import { CaptionGuard } from "../caption-guard";
import { Footage } from "../footage";
import { CLIP_LOOP_MS, HERO_CLIPS, type HeroClip } from "../hero-data";
import { fadeTo, ramp, smooth, useAt } from "../motion";
import type { FeatureContext } from "../stage";
import type { WallClip } from "../wall";
import { cardPoster, cardVideo, PRESET_GROUPS, type PanelPreset } from "./caption-presets";
import { boxStyle, cursorAlong, frameBoxOf, pointIn } from "./scene-kit";
import { type CursorScript, cursorScript, StageCursor } from "./cursor-script";
import { sceneOf, setPlace } from "./slot-pose";
import "./captions.css";

/** This scene's number in the scene position (`features-section.tsx`). */
const SCENE = 1;
/** The layer shows while the scroll is anywhere between Find and Reframe; the script runs while the scene rests. */
const LIVE = (x: number) => x > SCENE - 1 && x < SCENE + 1;
const REST = (x: number) => x === SCENE;
/* Scroll mode, while the scene rests: the demo follows the scroll (`demo`, 0 to 1). The cursor picks the script's three
   styles at `PICKS`; the list scrolls down to the Motion group over `LIST` in between. */
const PICKS = [0.18, 0.5, 0.8] as const;
const LIST = [0.28, 0.44] as const;
/** The cursor's three picks: one of the cards the clips landed on, then two Motion styles further down. */
const SCRIPT = ["cutout", "hollow", "lyrics"] as const;
const FINAL = SCRIPT[2];
/** Posters fetched once the page is idle: the first rows of each group. */
const PRELOAD = [...(PRESET_GROUPS[0]?.presets ?? []), ...(PRESET_GROUPS[1]?.presets.slice(0, 6) ?? [])].map((preset) => preset.id);
/** The first two rows of the list, decoded at mount so the panel fades in with its pictures. */
const FIRST_POSTERS = (PRESET_GROUPS[0]?.presets ?? []).slice(0, 6).map((preset) => preset.id);
const presetName = (id: string) =>
  PRESET_GROUPS.flatMap((group) => group.presets).find((preset) => preset.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);

type Layer = { left: number; top: number; width: number; height: number };

/** Blocks mode's big clip: the highest-scored one, as on the wall. */
const OWN_BIG: HeroClip | undefined = HERO_CLIPS.reduce<HeroClip | undefined>((best, clip) => (!best || clip.score > best.score ? clip : best), undefined);

function bigIndexOf(clips: readonly WallClip[]): number {
  let best = 0;
  clips.forEach((entry, index) => {
    if (entry.clip.score > (clips[best]?.clip.score ?? 0)) best = index;
  });
  return best;
}

/**
 * Captions. As the scroll comes from Find, the highest-scored clip grows into a large 9:16 clip at the left of centre
 * while the other four tuck under it and fade (`driveDeck`), and the Studio's Captions panel fades in beside it once the
 * clip is clear; all of it follows the scroll. While the scene rests its demo follows the scroll too (in blocks mode
 * a script plays it): a
 * drawn cursor picks three presets; the big clip's caption (the wall's own painter, same words and clock) changes with
 * each. The visitor can then pick any card. In blocks mode (under 900 px, reduced motion) the scene has its own big
 * clip beside the panel.
 */
export function CaptionsPanel({ wall, progress, at, demo, phase, mode, playing, say }: FeatureContext) {
  const big = useMemo(() => (wall ? bigIndexOf(wall.clips) : 2), [wall]);
  const own = wall?.clips[big]?.clip.presetId ?? OWN_BIG?.presetId ?? "dossier";
  const [selected, setSelected] = useState(own);
  const [layer, setLayer] = useState<Layer | null>(null);
  const live = useAt(mode === "scroll" ? at : null, LIVE);
  /** The scene rests: its script may run. */
  const entered = useAt(mode === "scroll" ? at : null, REST);
  const [taken, setTaken] = useState(false);
  const takenRef = useRef(false);
  const doneRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);
  const scriptRef = useRef<CursorScript | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  /** Re-reads the scene position (set while the scene is mounted in scroll mode). */
  const followRef = useRef<(() => void) | null>(null);
  const scene = sceneOf(wall);
  const active = phase === "active";

  const measure = useCallback((): Layer | null => {
    const pin = sceneOf(wall);
    return pin ? frameBoxOf(pin) : null;
  }, [wall]);

  // Scroll mode: the scene layer mounts ahead of its step (once the page is idle, or at once if the scroll is already
  // on its way here) and stays mounted, hidden, so the clip always has its place to travel to.
  useLayoutEffect(() => {
    if (mode !== "scroll" || !wall) {
      setLayer(null);
      return;
    }
    const place = () => {
      const next = measure();
      setLayer((prior) => (prior && next && prior.left === next.left && prior.top === next.top && prior.width === next.width && prior.height === next.height ? prior : next));
    };
    if (live) place();
    const idle = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(place, { timeout: 1200 }) : window.setTimeout(place, 600);
    window.addEventListener("resize", place);
    return () => {
      if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idle);
      else window.clearTimeout(idle);
      window.removeEventListener("resize", place);
    };
  }, [mode, live, wall, measure]);

  // Scroll mode: the preview's box is where the best clip stands while this scene rests (`driveDeck` moves it there).
  const layerReady = layer !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layer` re-registers the place when the frame resizes
  useLayoutEffect(() => {
    if (mode !== "scroll" || !wall || !layerReady) return;
    setPlace(SCENE, { el: () => clipRef.current, radius: 20 });
    // The layer has just mounted: its panel takes the opacity the scene position gives it.
    followRef.current?.();
    return () => setPlace(SCENE, null);
  }, [mode, wall, layerReady, layer]);

  // Scroll mode: the panel and the big clip's caption follow the scroll. The caption It wears the selected style from half-way in from Find
  // (its own style on Find's side; the caption fades out and back around the swap, so the style never changes in
  // view), and fades out as the scroll moves on to Reframe, whose result has no caption.
  useEffect(() => {
    if (mode !== "scroll" || !wall || !at) return;
    const hero = wall.clips[big];
    if (!hero) return;
    let worn: string | null | undefined;
    const follow = () => {
      const x = at.get();
      const style = selectedRef.current !== own ? selectedRef.current : null;
      const wear = x > 0.5 ? style : null;
      if (wear !== worn) {
        worn = wear;
        wall.setPreset(big, wear);
      }
      const o = x > SCENE ? 1 - ramp(x, SCENE + 0.02, SCENE + 0.15) : style ? ramp(Math.abs(x - 0.5), 0.05, 0.2) : 1;
      const value = o >= 0.999 ? "" : o.toFixed(3);
      for (const caption of hero.el.querySelectorAll<HTMLElement>(".hw__caption")) if (caption.style.opacity !== value) caption.style.opacity = value;
      // The panel: in once the other four clips have gone from under it, out before the clip crosses it to Reframe.
      fadeTo(rootRef.current?.querySelector<HTMLElement>(".hcap__panel"), ramp(x, 0.38, 0.83) * (1 - ramp(x, SCENE, SCENE + 0.15)));
    };
    followRef.current = follow;
    follow();
    const unsubscribe = at.subscribe(follow);
    return () => {
      unsubscribe();
      followRef.current = null;
      wall.setPreset(big, null);
      for (const caption of hero.el.querySelectorAll<HTMLElement>(".hw__caption")) caption.style.opacity = "";
    };
  }, [mode, wall, at, big, own]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection is read through `selectedRef`
  useEffect(() => {
    followRef.current?.();
  }, [selected]);

  // Scroll mode, until the visitor takes the panel over: the demo as a function of its progress. The style picked, how
  // far the list has scrolled and where the drawn cursor is all follow from it, so scrolling back undoes each pick.
  const layerUp = layer !== null;
  useEffect(() => {
    // Staged while the layer is in view, and again each time it comes back (whatever the list was left at).
    if (mode !== "scroll" || !demo || !layerUp || !live) return;
    const stage = () => {
      if (takenRef.current) return;
      const d = demo.get();
      const pick = d >= PICKS[2] ? SCRIPT[2] : d >= PICKS[1] ? SCRIPT[1] : d >= PICKS[0] ? SCRIPT[0] : own;
      if (pick !== selectedRef.current) {
        selectedRef.current = pick;
        setSelected(pick);
      }
      const root = rootRef.current;
      const box = scrollRef.current;
      if (!root || !box) return;
      const group = root.querySelector('[data-group="Motion"]');
      const top = group ? Math.max(0, group.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 8) : 0;
      const scrolled = Math.round(top * smooth(ramp(d, LIST[0], LIST[1])));
      if (box.scrollTop !== scrolled) box.scrollTop = scrolled;
      const card = (id: string) => pointIn(root, root.querySelector(`[data-preset="${id}"] [data-card-media]`), 0.55, 0.6);
      const [a, b, c] = [card(SCRIPT[0]), card(SCRIPT[1]), card(SCRIPT[2])];
      cursorAlong(cursorRef.current, d, [
        { at: 0.03, x: a.x + 60, y: a.y + 140 },
        { at: PICKS[0], ...a },
        { at: LIST[0], ...a },
        { at: PICKS[1], ...b },
        { at: 0.64, ...b },
        { at: PICKS[2], ...c },
        { at: 0.9, ...c },
        { at: 0.97, x: c.x + 50, y: c.y + 110 },
      ]);
    };
    stage();
    return demo.subscribe(stage);
  }, [mode, demo, own, layerUp, live]);

  // The first rows of tiles, decoded at mount.
  useEffect(() => {
    for (const id of FIRST_POSTERS) {
      const img = new window.Image();
      img.src = cardPoster(id);
      void img.decode().catch(() => {});
    }
  }, []);

  // The script's picks and the first rows, fetched once the page is idle.
  useEffect(() => {
    const load = () => {
      for (const id of PRELOAD) {
        const img = new window.Image();
        img.src = cardPoster(id);
      }
    };
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(load, 1500);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(load, { timeout: 4000 });
    return () => window.cancelIdleCallback(idle);
  }, []);

  // The typed bar names the selected style.
  useEffect(() => {
    say(`Caption style: ${presetName(selected)}`);
  }, [say, selected]);

  // Tabs mode: the wall's own clip is the big clip; bring it into view.
  useEffect(() => {
    if (mode === "tabs" && active && wall) wall.reveal(big, { animate: true });
  }, [mode, active, wall, big]);

  // Back before the section engages: the script re-arms.
  useEffect(() => {
    if (phase !== "before") return;
    takenRef.current = false;
    doneRef.current = false;
    setTaken(false);
    setSelected(own);
  }, [phase, own]);

  // The script: three picks with the drawn cursor.
  const ready = mode === "scroll" ? entered : true;
  useEffect(() => {
    // Blocks mode only: on desktop the demo follows the scroll (`stageDemo`).
    if (mode === "scroll" || !active || !playing || !ready) return;
    let script: CursorScript | null = null;
    const start = () => {
      if (script || takenRef.current || doneRef.current) return;
      if (mode === "tabs" && progress.get() === 0) return;
      const root = rootRef.current;
      const cursor = cursorRef.current;
      if (!root || !cursor) return;
      const card = (id: string) => () => root.querySelector(`[data-preset="${id}"] [data-card-media]`);
      const scroller = () => scrollRef.current;
      const axis = "x" as "x" | "y";
      script = cursorScript(root, cursor, { delay: 0.35 });
      scriptRef.current = script;
      script
        .enter(card(SCRIPT[0]))
        .move(card(SCRIPT[0]), 0.8)
        .click(card(SCRIPT[0]), () => setSelected(SCRIPT[0]))
        .wait(1.7)
        .scroll(scroller, () => (axis === "y" ? root.querySelector('[data-group="Motion"]') : root.querySelector(`[data-preset="${SCRIPT[1]}"]`)), 0.8, axis)
        .move(card(SCRIPT[1]), 0.6)
        .click(card(SCRIPT[1]), () => setSelected(SCRIPT[1]))
        .wait(1.7)
        .move(card(SCRIPT[2]), 0.6)
        .click(card(SCRIPT[2]), () => {
          setSelected(SCRIPT[2]);
          doneRef.current = true;
        })
        .hide(0.9);
    };
    start();
    const unsubscribe = progress.subscribe(start);
    return () => {
      unsubscribe();
      if (script) {
        script.kill();
        scriptRef.current = null;
        // Paused mid-script: finish where it was going. Scrolled away mid-script: it stops where it is and starts
        // over when the scene rests again.
        if (!playingRef.current && !takenRef.current && !doneRef.current) {
          doneRef.current = true;
          setSelected(FINAL);
        }
      }
    };
  }, [active, playing, ready, mode, progress]);

  // Paused or reduced motion on arrival: the finished pick.
  useEffect(() => {
    if (active && !playing && !takenRef.current && !doneRef.current) {
      doneRef.current = true;
      setSelected(FINAL);
    }
  }, [active, playing]);

  const takeOver = useCallback(() => {
    if (takenRef.current) return;
    takenRef.current = true;
    setTaken(true);
    scriptRef.current?.kill();
    scriptRef.current = null;
    // Desktop: the drawn cursor was the scroll's; it goes as the visitor takes over.
    if (cursorRef.current) cursorRef.current.style.opacity = "0";
  }, []);

  const pick = useCallback(
    (id: string) => {
      takeOver();
      setSelected(id);
    },
    [takeOver],
  );

  const panel = (
    <div className="hcap__panel">
      {mode === "scroll" ? (
        <div className="hcap__head">
          <span className="hcap__title">Captions</span>
          <svg className="hcap__close" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </div>
      ) : null}
      {/* The tabs stay put while the list scrolls under them, so the list rests on a label and whole rows. */}
      {mode === "scroll" ? (
        <div className="hcap__tabs" aria-hidden="true">
          <span className="hcap__tab" data-current="">
            Presets
          </span>
          <span className="hcap__tab">Customize</span>
        </div>
      ) : null}
      <div ref={scrollRef} className="hcap__scroll" data-lenis-prevent={taken ? "" : undefined}>
        <div className="hcap__groups">
          {PRESET_GROUPS.map(({ group, presets }) => (
            <section key={group} className="hcap__group" data-group={group} aria-label={group}>
              <p className="hcap__label">{group}</p>
              <div className="hcap__grid">
                {presets.map((preset) => (
                  <PresetCard
                    key={preset.id}
                    preset={preset}
                    selected={selected === preset.id}
                    playing={playing}
                    onPick={pick}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );

  if (mode === "tabs") {
    if (!active) return null;
    return (
      <div
        ref={rootRef}
        className="hcap"
        data-mode="tabs"
        onPointerDownCapture={takeOver}
        onKeyDownCapture={(event) => {
          if (event.key !== "Tab") takeOver();
        }}
      >
        <div className="hcap__own">
          {OWN_BIG ? (
            <>
              <Footage poster={OWN_BIG.poster} video={OWN_BIG.video} alt={OWN_BIG.alt} playing={playing} sizes="(max-width: 899px) 60vw, 320px" />
              <span className="hcap__own-caption" aria-hidden="true">
                <CaptionGuard resetKey={selected}>
                  <ProductCaptionLazy
                    presetId={selected}
                    words={[...OWN_BIG.words]}
                    loopMs={CLIP_LOOP_MS}
                    playing={playing}
                    anchorYPct={selected === OWN_BIG.presetId ? OWN_BIG.anchorYPct : undefined}
                    boost={OWN_BIG.boost}
                    stillMs={(OWN_BIG.words.at(-1)?.startMs ?? 0) + 900}
                  />
                </CaptionGuard>
              </span>
            </>
          ) : null}
        </div>
        {panel}
        <StageCursor ref={cursorRef} />
      </div>
    );
  }

  if (!layer || !scene) return null;
  return createPortal(
    <div
      ref={rootRef}
      className="hcap"
      data-mode="scroll"
      data-live={live ? "" : undefined}
      style={boxStyle(layer)}
      onPointerDownCapture={takeOver}
      onKeyDownCapture={(event) => {
        if (event.key !== "Tab") takeOver();
      }}
    >
      <div ref={clipRef} className="hcap__clip" aria-hidden="true" />
      {panel}
      <StageCursor ref={cursorRef} />
    </div>,
    scene,
  );
}

/** One preset card, as the Studio draws it (`preset-card.tsx`): the recorded clip plays while hovered or focused. */
const PresetCard = memo(function PresetCard({
  preset,
  selected,
  playing,
  onPick,
}: {
  preset: PanelPreset;
  selected: boolean;
  playing: boolean;
  onPick(id: string): void;
}) {
  const [hot, setHot] = useState(false);
  const [shown, setShown] = useState(false);
  const live = hot && playing;
  return (
    <button
      type="button"
      className="hcap__card"
      data-preset={preset.id}
      aria-pressed={selected}
      aria-label={`${preset.name} caption preset`}
      onClick={() => onPick(preset.id)}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setHot(true);
      }}
      onPointerLeave={() => {
        setHot(false);
        setShown(false);
      }}
      onFocus={() => setHot(true)}
      onBlur={() => {
        setHot(false);
        setShown(false);
      }}
    >
      <span className="hcap__media" data-card-media="">
        <Image className="hcap__poster" src={cardPoster(preset.id)} alt="" fill unoptimized />
        {live ? (
          <video
            className="hcap__video"
            data-shown={shown ? "" : undefined}
            src={cardVideo(preset.id)}
            muted
            loop
            playsInline
            autoPlay
            onPlaying={() => setShown(true)}
          />
        ) : null}
        {selected ? (
          <span className="hcap__check" aria-hidden="true">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8.5l3 3 6-7" />
            </svg>
          </span>
        ) : null}
        {selected ? (
          <span className="hcap__edit" aria-hidden="true">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5zM15 5l4 4" />
            </svg>
          </span>
        ) : null}
      </span>
      <span className="hcap__name">{preset.name}</span>
    </button>
  );
});
