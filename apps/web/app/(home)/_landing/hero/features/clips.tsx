"use client";

import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Footage } from "../footage";
import { HERO_CLIPS, type HeroClip } from "../hero-data";
import { EASE, gsap, ramp, smooth } from "../motion";
import type { FeatureContext } from "../stage";
import { Icon } from "./icons";
import { SceneLayer, useSceneBox } from "./scene-kit";
import { sceneOf } from "./slot-pose";
import "./clips.css";

/**
 * Where the wall's row of five lies in the frame, in fractions of the frame's width: left edge, top edge, width.
 * `features-section.tsx` scales the wall onto it; the board below draws the project page around it.
 */
export const CLIPS_ROW = { x: 0.045, y: 0.24, w: 0.91 } as const;

type SortKey = "virality" | "timeline";

const COMPARE: Record<SortKey, (a: HeroClip, b: HeroClip) => number> = {
  virality: (a, b) => b.score - a.score,
  timeline: (a, b) => a.startSec - b.startSec,
};

/** How long the clips hold in timeline order before they reorder by score, once the feature is in view (s). */
const SORT_AFTER = 1.1;
/** Scroll mode: the part of the scene's demo progress (0 to 1) over which the clips reorder by score. */
const SORT_OVER = [0.3, 0.7] as const;

function orderFor(sort: SortKey): number[] {
  return HERO_CLIPS.map((clip, index) => ({ clip, index }))
    .sort((a, b) => COMPARE[sort](a.clip, b.clip))
    .map((entry) => entry.index);
}

/**
 * Find the clips: the project page. In scroll mode the wall is its row of clip cards (each clip carries its
 * label and title under it, `wall.tsx`), and this draws the page's title over the frame around them.
 * The clips arrive in timeline order and, after a beat, reorder by virality score. In blocks mode the board has its
 * own five cards.
 */
export function ClipsPanel({ wall, progress, demo, phase, mode, motion, playing }: FeatureContext) {
  const scroll = mode === "scroll";
  const active = phase === "active";
  const pin = scroll ? sceneOf(wall) : null;
  const box = useSceneBox(pin);
  const [sort, setSort] = useState<SortKey>("timeline");
  const applied = useRef<SortKey>("timeline");

  // Scroll mode: the reorder follows the scroll. The row is laid out in score order and each clip is offset back toward
  // its place in timeline order by what is left of the demo's reorder (`SORT_OVER`), so the clips slide into score
  // order as the scroll advances and back out as it returns. By the time the scroll moves on toward Caption the offsets
  // are zero and the clips are `driveDeck`'s.
  useEffect(() => {
    if (!scroll || !wall || !demo) return;
    const timeline = orderFor("timeline");
    const virality = orderFor("virality");
    let laid: "timeline" | "virality" = "timeline";
    const stage = () => {
      const e = smooth(ramp(demo.get(), SORT_OVER[0], SORT_OVER[1]));
      const want = e > 0 ? "virality" : "timeline";
      if (want !== laid) {
        laid = want;
        wall.setOrder(want === "virality" ? virality : timeline, { animate: false });
      }
      const first = wall.clips[virality[0] ?? 0]?.el;
      const second = wall.clips[virality[1] ?? 0]?.el;
      const pitch = first && second && want === "virality" ? second.offsetLeft - first.offsetLeft : 0;
      for (const entry of wall.clips) {
        // A clip the scroll has already taken toward Caption keeps the pose `driveDeck` gave it.
        if ("posed" in entry.el.dataset) continue;
        const offset = e > 0 && e < 1 ? (timeline.indexOf(entry.index) - virality.indexOf(entry.index)) * pitch * (1 - e) : 0;
        entry.el.style.transform = offset ? `translate3d(${offset.toFixed(2)}px, 0, 0)` : "";
        entry.el.style.zIndex = offset > 0 ? "2" : offset < 0 ? "1" : "";
        // The text under the clips steps back while they cross (two titles would print over each other) and returns
        // as they settle.
        const text = entry.el.querySelector<HTMLElement>(".hw__card");
        const shown = e <= 0 || e >= 1 ? "" : Math.max(1 - ramp(e, 0, 0.12), ramp(e, 0.88, 1)).toFixed(3);
        if (text && text.style.opacity !== shown) text.style.opacity = shown;
      }
      setSort(e >= 0.5 ? "virality" : "timeline");
    };
    stage();
    return demo.subscribe(stage);
  }, [scroll, wall, demo]);

  // Blocks mode: the board's own cards follow `sort` (see `OwnCards`).
  useEffect(() => {
    if (!scroll) applied.current = sort;
  }, [scroll, sort]);

  // Blocks mode, back before the section engages: timeline order again, so the reorder plays next time.
  useEffect(() => {
    if (!scroll && phase === "before") setSort("timeline");
  }, [scroll, phase]);

  // On entry: a beat in timeline order, then the clips reorder by score. Paused or reduced motion: sorted at once.
  useEffect(() => {
    // Blocks mode only: on desktop the reorder follows the scroll (above).
    if (scroll || !active || applied.current !== "timeline") return;
    if (!playing) {
      setSort("virality");
      return;
    }
    let call: gsap.core.Tween | null = null;
    const start = () => {
      if (call || (!scroll && progress.get() === 0)) return;
      call = gsap.delayedCall(SORT_AFTER, () => setSort("virality"));
    };
    start();
    const unsubscribe = progress.subscribe(start);
    return () => {
      unsubscribe();
      if (call) {
        call.kill();
        // Left before the reorder: finish where it was going.
        setSort("virality");
      }
    };
  }, [active, playing, scroll, progress]);

  const board = (
    <Board
      own={!scroll}
      shown={phase !== "after"}
      sort={sort}
      motion={motion}
      playing={playing && active}
      style={scroll && box ? { left: box.left, top: box.top, width: box.width, height: box.height } : undefined}
    />
  );

  if (!scroll) return board;
  if (!pin || !box) return null;
  return (
    <SceneLayer pin={pin} z="over">
      {board}
    </SceneLayer>
  );
}

type BoardProps = {
  /** Blocks mode: draw the five cards here (scroll mode: the wall's clips are the cards). */
  own: boolean;
  shown: boolean;
  sort: SortKey;
  motion: boolean;
  playing: boolean;
  style?: CSSProperties;
};

/** The project page (`product-ui/02-project.png`), reduced to its title and the clip cards. */
function Board({ own, shown, sort, motion, playing, style }: BoardProps) {
  return (
    <div
      className={own ? "hcb hcb--own" : "hk-scene hcb"}
      data-shown={shown ? "" : undefined}
      style={{ ...style, "--row-x": CLIPS_ROW.x, "--row-y": CLIPS_ROW.y, "--row-w": CLIPS_ROW.w } as CSSProperties}
    >
      <div className="hcb__top">
        <p className="hcb__crumb">
          <Icon name="chevronLeft" size={16} />
          Projects
        </p>
        <h4 className="hcb__title">Studio Hours, episode 112</h4>
        <p className="hcb__meta">
          <span>58:40</span>
          <span aria-hidden="true">·</span>
          <span>5 clips found</span>
        </p>
      </div>
      {own ? <OwnCards sort={sort} motion={motion} playing={playing} /> : null}
    </div>
  );
}

/** Blocks mode: the five clip cards, reordered with a FLIP when the sort changes. */
function OwnCards({ sort, motion, playing }: { sort: SortKey; motion: boolean; playing: boolean }) {
  const order = orderFor(sort);
  const listRef = useRef<HTMLUListElement>(null);
  const before = useRef<Map<string, DOMRect>>(new Map());
  const key = order.join(",");

  // Before the DOM moves: where each card is now (read during render of the previous order, kept in a ref).
  const snapshot = () => {
    const map = new Map<string, DOMRect>();
    for (const el of Array.from(listRef.current?.children ?? [])) map.set((el as HTMLElement).dataset.id ?? "", el.getBoundingClientRect());
    return map;
  };
  const last = useRef(key);
  if (last.current !== key && listRef.current) {
    before.current = snapshot();
    last.current = key;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each reorder (`key`), reading the snapshot taken before it
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || before.current.size === 0) return;
    for (const el of Array.from(list.children) as HTMLElement[]) {
      const from = before.current.get(el.dataset.id ?? "");
      if (!from) continue;
      const to = el.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      gsap.fromTo(el, { x: dx, y: dy }, { x: 0, y: 0, duration: motion ? 0.9 : 0, ease: EASE, clearProps: "transform" });
    }
    before.current = new Map();
  }, [key, motion]);

  return (
    <ul ref={listRef} className="hcb__cards" aria-label="Clips found in the sample video">
      {order.map((index) => {
        const clip = HERO_CLIPS[index];
        if (!clip) return null;
        return (
          <li key={clip.id} data-id={clip.id} className="hcb-card">
            <span className="hcb-card__media">
              <Footage poster={clip.poster} video={clip.video} alt={clip.alt} playing={playing} sizes="(max-width: 899px) 45vw, 220px" />
              <span className="hcb-card__score">
                <span className="hcb-card__num">{clip.score}</span>
                <span className="lp-sr"> Virality</span>
              </span>
            </span>
            <span className="hcb-card__label">{clip.label}</span>
            <span className="hcb-card__title">{clip.title}</span>
            <span className="lp-sr">{clip.range}</span>
          </li>
        );
      })}
    </ul>
  );
}
