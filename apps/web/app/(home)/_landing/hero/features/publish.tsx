"use client";

import { type KeyboardEvent, type PointerEvent, startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { socialLogoNeedsPlate } from "@/lib/social-logos";
import { PlatformIcon } from "../../../_components/platform-icon";
import { HERO_CLIPS } from "../hero-data";
import { EASE, fadeTo, gsap, ramp, smooth, useAt } from "../motion";
import type { FeatureContext } from "../stage";
import { Icon } from "./icons";
import { CAPTIONS, HANDLE, PLAN, PLATFORMS, type PostPlan, TODAY, WEEK, WEEK_LABEL, WEEK_POSTS } from "./publish-data";
import {
  type Box,
  boxStyle,
  Cursor,
  pointIn,
  SceneLayer,
  useInertWall,
  useSceneBox,
} from "./scene-kit";
import { placeRect, sceneOf, setPlace, TO_QUEUE } from "./slot-pose";
import "./publish.css";

/** Where a clip's post is: in the stack, flying (to a day, or home to the wall when `day` is null), or on a day. */
type Loc = { kind: "stack" } | { kind: "fly"; day: number | null } | { kind: "day"; day: number };

const CLIPS = HERO_CLIPS.map((_, index) => index);
/** The queue starts with the best clip's post in front: its card is what that clip turns into as the queue fans out. */
const BEST = HERO_CLIPS.reduce((best, clip, index) => (clip.score > (HERO_CLIPS[best]?.score ?? 0) ? index : best), 0);
const DECK_START = [BEST, ...CLIPS.filter((clip) => clip !== BEST)];
const STACK_ALL: Loc[] = CLIPS.map(() => ({ kind: "stack" }));
/** Days after the script: every queued post on its planned day. */
const FINAL_DAYS = PLAN.map((plan) => plan.day);
/** The post the review panel shows once the queue is empty, until the visitor picks another. */
const LAST = CLIPS.length - 1;

/* Linktree's stack (research/video-motion-spec.md 3.2): each card one slot right of the one in front and a little
   smaller; the front card fades in 150 ms while the rest advance one slot in 350 ms. The front card takes the area's
   full height, so it stays large enough to read. */
const SLOTS = 5;
const OFFSET_RATIO = 0.055;
const FADE = 0.15;
const ADVANCE = 0.35;
/** An approved card's flight into its day (blocks mode; the scroll path's script is quicker, `PACE`). */
const FLY = 0.7;

/** This scene's number in the scene position (`features-section.tsx`). */
const SCENE = 4;
/** The scene shows once the scroll has left Clean up for it; its script runs while it rests. */
const LIVE = (x: number) => x > SCENE - 1;
const REST = (x: number) => x >= SCENE;
/* The change from Clean up (0 to 1, following the scroll), on a fresh queue: the cards fan out of the best clip. Each
   the clip is held on one frame while its own card fades in over it with that frame (`TO_QUEUE` in slot-pose.ts,
   `holdClip`); then the cards set off, front card first, `FAN_STEP` apart, each travelling to its slot over `FAN_SPAN`; the Queue pill shows once the front card is home; the
   review panel fades in beside them and the calendar once they have fanned past its header (`PANELS.fan`).
   Once the best clip's post stands in the calendar the clip itself travels between Clean up's box and that post
   (`TO_POST`, `driveDeck`): what is left of the stack then fades in place with the review panel, and both panels wait
   until the clip has passed them (`PANELS.post`). */
const FAN_STEP = 0.03;
const FAN_SPAN = 0.6;
const PILL_AT = [0.8, 0.95] as const;
/* Scroll mode, while the scene rests: the demo follows the scroll (`demo`, 0 to 1). Each queued post in turn is
   approved and travels to its day over `FLIGHT_SPAN` of the demo, `FLIGHT_STEP` apart, from `FLIGHT_AT`, the rest of the
   stack moving up behind it; then the calendar takes the stack's room and the pill docks as its Queue button
   (`WIDEN`). Scrolling back undoes it in the same order. */
const FLIGHT_AT = 0.04;
const FLIGHT_STEP = 0.17;
const FLIGHT_SPAN = 0.15;
const WIDEN = [0.88, 1] as const;
const mixBox = (a: Box, b: Box, t: number): Box => ({ left: a.left + (b.left - a.left) * t, top: a.top + (b.top - a.top) * t, width: a.width + (b.width - a.width) * t, height: a.height + (b.height - a.height) * t });
/** When the review panel and the calendar fade in, as parts of the change, for each of the two ways in. */
const PANELS = {
  fan: { review: [0.3, 0.6], calendar: [0.55, 0.9] },
  post: { review: [0.7, 0.84], calendar: [0.84, 0.92] },
} as const;

/** The script's waits, seconds: short on the scroll path (the visitor is passing through), longer in blocks mode. */
const PACE = {
  scroll: { fly: 0.52, shuffle: 0.45, next: 0.45, nextLong: 0.45, cursorIn: 0.45, reach: 0.45, carry: 0.6 },
  tabs: { fly: FLY, shuffle: 1.25, next: 1.0, nextLong: 1.2, cursorIn: 1.1, reach: 0.7, carry: 0.8 },
} as const;

/** A card's two faces: the platform card and the calendar post it turns into. */
function facesOf(card: HTMLElement | null | undefined) {
  return { front: card?.querySelector<HTMLElement>(".hp-card__front") ?? null, post: card?.querySelector<HTMLElement>(".hp-card__post") ?? null };
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/**
 * Publish: the queue's platform post cards fan out of the best clip into a diagonal stack (the Queue pill holding
 * its place through every change); beside it, the review panel and the product's week calendar, which already holds a
 * post that went out this morning and one scheduled earlier. On desktop the queue fans out and the demo below then
 * follow the scroll (`fan`, `stageDemo`); in blocks mode a script plays it. The front card is approved and drops into its
 * day; the rest follow one by one, the stack shuffling between some of them (the front card fades while the others
 * advance), and a drawn cursor drags the last card from the stack onto its day. The calendar then takes the width and
 * the pill becomes the calendar's Queue button. The visitor can drag any post (or a card from the stack) to a day, move a focused post with the arrow
 * keys, and click a stacked card to bring it to the front.
 */
export function PublishPanel({ wall, progress, at, demo, phase, mode, motion, playing, say }: FeatureContext) {
  const active = phase === "active";
  const scroll = mode === "scroll";
  const pin = scroll ? sceneOf(wall) : null;
  const box = useSceneBox(pin);

  /** Scroll mode: the scene shows (the scroll has left Clean up for it). */
  const present = useAt(scroll ? at : null, LIVE);
  /** Scroll mode: the scene is rendered ahead of its step (once the page is idle) and kept, hidden. */
  const [mounted, setMounted] = useState(false);
  const resting = useAt(scroll ? at : null, REST);
  const [tabsEntered, setTabsEntered] = useState(false);
  /** The scene rests (scroll mode) or stands (blocks mode): its script may run and its cards are the visitor's. */
  const entered = scroll ? resting : tabsEntered;
  const enteredRef = useRef(entered);
  enteredRef.current = entered;
  const [locs, setLocs] = useState<Loc[]>(STACK_ALL);
  const [deck, setDeck] = useState<number[]>(CLIPS);
  const [days, setDays] = useState<number[]>(PLAN.map((plan) => plan.day));
  const [wide, setWide] = useState(false);
  const [pillDocked, setPillDocked] = useState(false);
  /** The post the review panel shows once the stack is empty (the stack's front card until then). */
  const [selected, setSelected] = useState<number>(LAST);
  const [approving, setApproving] = useState(false);

  const sceneRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const calRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const queueRef = useRef<HTMLSpanElement>(null);
  const cursorEl = useRef<HTMLSpanElement | null>(null);
  const cardRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const postRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const dayRefs = useRef<(HTMLDivElement | null)[]>([]);
  const focusPost = useRef<number | null>(null);
  const flipFrom = useRef<Map<number, Box>>(new Map());
  const taken = useRef(false);
  const gen = useRef(0);
  const script = useRef<gsap.core.Timeline | null>(null);
  const genAtEnter = useRef(0);
  /** Scroll mode: places the stacked cards for the scene position (set below). */
  const fanRef = useRef<(() => void) | null>(null);
  /** Scroll mode: ends the scroll-staged demo where it stands, as the visitor takes over (set below). */
  const squareUpRef = useRef<(() => void) | null>(null);
  /** The best clip's card shows the frame the clip was held on as it gave way (drawn here, copied into the card). */
  const liveRef = useRef<HTMLCanvasElement | null>(null);
  const snapRef = useRef<HTMLCanvasElement | null>(null);
  /** The best clip is being held on that frame (the scroll is past `TO_QUEUE[0]` on a fresh queue). */
  const frozenRef = useRef(false);
  /** The card's frame around its thumbnail, px (above, and below with the handle line), measured once per layout. */
  const cardFrame = useRef<{ top: number; bottom: number } | null>(null);
  /** The last widening value written to the scene (`--hp-w`). */
  const wideShown = useRef("");
  /** Scroll mode: the discrete state the demo last asked React to draw. */
  const stagedKey = useRef("");
  /** Scroll mode: stages the demo for its progress (set below). */
  const stageRef = useRef<((force?: number) => void) | null>(null);
  /** The stack's width, the column gap and the pill's box before the calendar widens (measured as the widening starts). */
  const wideBase = useRef<{ stack: number; gap: number; pill: Box } | null>(null);
  /** Delayed calls still to come (the widening's dock, a finishing pass's flights), so leaving rest can cancel them. */
  const timers = useRef(new Set<gsap.core.Tween>());

  const locsRef = useRef(locs);
  locsRef.current = locs;
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const daysRef = useRef(days);
  daysRef.current = days;
  const wideRef = useRef(wide);
  wideRef.current = wide;
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const activeRef = useRef(active);
  activeRef.current = active;

  useInertWall(wall, scroll && present);

  useEffect(() => {
    if (!scroll || !wall) return;
    if (present) {
      setMounted(true);
      return;
    }
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(() => setMounted(true), 900);
      return () => window.clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(() => setMounted(true), { timeout: 1800 });
    return () => window.cancelIdleCallback(idle);
  }, [scroll, wall, present]);

  /* ---------- Geometry (scene px) ---------- */

  const rel = useCallback((r: Box): Box => {
    const s = sceneRef.current?.getBoundingClientRect();
    return { left: r.left - (s?.left ?? 0), top: r.top - (s?.top ?? 0), width: r.width, height: r.height };
  }, []);

  const stackGeo = useCallback(() => {
    const area = stackRef.current;
    if (!area) return null;
    const r = rel(area.getBoundingClientRect());
    // Room under the front card for the half of the Queue pill that hangs below it.
    const below = 24;
    const h = Math.round(Math.min(r.height - below, ((r.width - (SLOTS - 1) * Math.min(r.width, 420) * OFFSET_RATIO) * 3) / 2));
    const w = Math.round(h / 1.5);
    const off = Math.round(Math.min((r.width - w) / (SLOTS - 1), w * 0.16));
    const top0 = r.top + Math.max(0, (r.height - below - h) / 2);
    const left0 = r.left + (r.width - (w + (SLOTS - 1) * off)) / 2;
    return {
      // Each card behind sits one step right and a little smaller, centred on the front card's middle.
      slot: (i: number): Box => {
        const k = 1 - 0.07 * i;
        return { left: left0 + i * off + w * (1 - k), top: top0 + (h * (1 - k)) / 2, width: w * k, height: h * k };
      },
      w,
      h,
    };
  }, [rel]);

  const slotBox = useCallback((i: number) => stackGeo()?.slot(i) ?? { left: 0, top: 0, width: 0, height: 0 }, [stackGeo]);

  /** The pill's resting place: over the front card's lower left. */
  const pillHome = useCallback(() => {
    const front = slotBox(0);
    return { left: front.left - 14, top: front.top + front.height - 22 };
  }, [slotBox]);

  /* ---------- Cards: placing, the stack, shuffles ---------- */

  // Each stacked card knows its depth (the cards behind the front one hide their text). Cards mount and unmount as
  // `locs` changes, so it runs on that too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when cards mount or unmount (`locs`)
  useEffect(() => {
    CLIPS.forEach((clip) => {
      const card = cardRefs.current[clip];
      if (!card) return;
      const depth = deck.indexOf(clip);
      if (depth < 0) delete card.dataset.depth;
      else card.dataset.depth = String(depth);
    });
  }, [deck, locs]);

  /** Copies the held frame (if any) into the best clip's card. */
  const paintLive = () => {
    const canvas = liveRef.current;
    const snap = snapRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!snap || snap.width === 0) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    canvas.width = snap.width;
    canvas.height = snap.height;
    ctx.drawImage(snap, 0, 0);
  };

  /**
   * Holds the best clip on its current frame and keeps that frame for its card (`hold` true), or lets the clip play on
   * from it (false). The card fades in over the held clip with the very same picture, so the hand-over shows one image
   * throughout; coming back, the clip resumes from the frame the card shows.
   */
  const holdClip = (hold: boolean) => {
    const video = wall?.clips[BEST]?.el.querySelector("video") ?? null;
    if (!hold) {
      if (video && playingRef.current) void video.play().catch(() => {});
      return;
    }
    video?.pause();
    const thumb = cardRefs.current[BEST]?.querySelector<HTMLElement>(".hp-card__thumb");
    const snap = snapRef.current ?? document.createElement("canvas");
    snapRef.current = snap;
    if (!video || video.readyState < 2 || !video.videoWidth || !thumb) {
      snap.width = 0;
      paintLive();
      return;
    }
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(thumb.clientWidth * ratio));
    const h = Math.max(1, Math.round(thumb.clientHeight * ratio));
    snap.width = w;
    snap.height = h;
    // Cover, centred: the crop the clip itself is drawn with.
    const scale = Math.max(w / video.videoWidth, h / video.videoHeight);
    const sw = w / scale;
    const sh = h / scale;
    snap.getContext("2d")?.drawImage(video, (video.videoWidth - sw) / 2, (video.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
    paintLive();
  };

  const holdClipRef = useRef(holdClip);
  holdClipRef.current = holdClip;

  // A card that mounts takes its place before paint: its slot, or (scroll mode, while the scroll is still on its way
  // here) wherever the fan puts it.
  useLayoutEffect(() => {
    let fresh = false;
    for (const clip of CLIPS) {
      const card = cardRefs.current[clip];
      if (!card || card.dataset.placed) continue;
      card.dataset.placed = "1";
      fresh = true;
      const { front, post } = facesOf(cardRefs.current[clip]);
      gsap.set(front, { opacity: 1 });
      gsap.set(post, { opacity: 0 });
      const index = deckRef.current.indexOf(clip);
      gsap.set(card, { ...slotBox(Math.max(0, index)), zIndex: 20 - index });
    }
    if (!scroll) return;
    if (fresh) paintLive();
    if (!enteredRef.current) {
      if (fresh) fanRef.current?.();
    } else stageRef.current?.();
  });

  // A post that changed day slides from where it was (FLIP), and keeps keyboard focus.
  useLayoutEffect(() => {
    for (const [clip, from] of flipFrom.current) {
      const post = postRefs.current[clip];
      if (!post) continue;
      const to = rel(post.getBoundingClientRect());
      gsap.fromTo(post, { x: from.left - to.left, y: from.top - to.top }, { x: 0, y: 0, duration: motionRef.current ? 0.45 : 0, ease: EASE, clearProps: "transform" });
    }
    flipFrom.current.clear();
    if (focusPost.current !== null) {
      postRefs.current[focusPost.current]?.focus({ preventScroll: true });
      focusPost.current = null;
    }
  });

  const layoutDeck = useCallback(
    (order: readonly number[], duration: number) => {
      order.forEach((clip, index) => {
        const card = cardRefs.current[clip];
        if (!card) return;
        gsap.to(card, { ...slotBox(index), zIndex: 20 - index, opacity: 1, scale: 1, duration, ease: "power2.out", overwrite: "auto" });
      });
    },
    [slotBox],
  );

  /** Moves the cards in front of `count` to the rear: they fade (150 ms) and come back behind; the rest advance. */
  const rotate = useCallback(
    (count: number) => {
      const order = deckRef.current;
      if (order.length < 2 || count <= 0) return;
      const leaving = order.slice(0, count);
      const next = [...order.slice(count), ...leaving];
      setDeck(next);
      deckRef.current = next;
      const animate = motionRef.current;
      next.forEach((clip, index) => {
        const card = cardRefs.current[clip];
        if (!card) return;
        if (leaving.includes(clip)) {
          gsap.killTweensOf(card);
          const tl = gsap.timeline();
          tl.to(card, { opacity: 0, scale: 0.96, duration: animate ? FADE : 0, ease: "none" });
          tl.set(card, { ...slotBox(index), zIndex: 20 - index, scale: 1 });
          tl.to(card, { opacity: 1, duration: animate ? 0.22 : 0, ease: "none" }, `+=${animate ? 0.12 : 0}`);
        } else gsap.to(card, { ...slotBox(index), zIndex: 20 - index, duration: animate ? ADVANCE : 0, ease: "power2.out", overwrite: "auto" });
      });
      if (pillRef.current && animate) gsap.fromTo(pillRef.current, { y: -5 }, { y: 0, duration: 0.4, ease: EASE });
    },
    [slotBox],
  );

  /** Flies clip's card from wherever it is to its day (its placeholder there), turning into the calendar post. */
  const flyToDay = useCallback(
    async (clip: number, day: number, duration: number) => {
      const card = cardRefs.current[clip];
      if (!card) return;
      const order = deckRef.current.filter((entry) => entry !== clip);
      if (order.length !== deckRef.current.length) {
        setDeck(order);
        deckRef.current = order;
        layoutDeck(order, motionRef.current ? ADVANCE : 0);
      }
      setDays((prior) => prior.map((value, index) => (index === clip ? day : value)));
      setLocs((prior) => prior.map((loc, index) => (index === clip ? { kind: "fly", day } : loc)));
      setSelected(clip);
      const myGen = gen.current;
      await nextFrame();
      if (gen.current !== myGen) return;
      const target = postRefs.current[clip];
      if (!target) return;
      const to = rel(target.getBoundingClientRect());
      const { front, post } = facesOf(cardRefs.current[clip]);
      gsap.killTweensOf(card);
      gsap.set(card, { zIndex: 40 });
      const tl = gsap.timeline({
        onComplete: () => {
          if (gen.current !== myGen) return;
          setLocs((prior) => prior.map((loc, index) => (index === clip ? { kind: "day", day } : loc)));
        },
      });
      tl.to(card, { ...to, rotationY: 0, scale: 1, opacity: 1, borderRadius: 8, duration, ease: EASE }, 0);
      tl.to(front, { opacity: 0, duration: duration * 0.35, ease: "none" }, duration * 0.3);
      tl.to(post, { opacity: 1, duration: duration * 0.35, ease: "none" }, duration * 0.3);
    },
    [layoutDeck, rel],
  );

  /** Moves a scheduled post to another day: it slides there (FLIP), the time stays. */
  const movePost = useCallback(
    (clip: number, day: number, keepFocus: boolean) => {
      const post = postRefs.current[clip];
      const clamped = Math.max(0, Math.min(WEEK.length - 1, day));
      if (post) flipFrom.current.set(clip, rel(post.getBoundingClientRect()));
      if (keepFocus) focusPost.current = clip;
      setSelected(clip);
      setDays((prior) => prior.map((value, index) => (index === clip ? clamped : value)));
      setLocs((prior) => prior.map((loc, index) => (index === clip ? { kind: "day", day: clamped } : loc)));
    },
    [rel],
  );

  /** The calendar takes the stack's room once the stack is empty, and the pill docks as its Queue button. */
  const widen = useCallback(
    (animate: boolean) => {
      if (wideRef.current) return;
      wideRef.current = true;
      setWide(true);
      const scene = sceneRef.current;
      const pill = pillRef.current;
      const queue = queueRef.current;
      const duration = animate ? 0.8 : 0;
      const stack = stackRef.current;
      if (scene && stack) {
        const gap = Number.parseFloat(getComputedStyle(scene).columnGap) || 0;
        gsap.fromTo(scene, { "--hp-stack": `${stack.offsetWidth}px`, "--hp-gap": `${gap}px` }, { "--hp-stack": "0px", "--hp-gap": "0px", duration, ease: EASE });
      }
      if (pill && queue) {
        const dock = gsap.delayedCall(animate ? 0.05 : 0, () => {
          timers.current.delete(dock);
          const to = rel(queue.getBoundingClientRect());
          gsap.to(pill, { left: to.left, top: to.top, width: to.width, height: to.height, y: 0, borderRadius: 10, backgroundColor: "#232323", color: "#f2f2f2", duration, ease: EASE, onComplete: () => setPillDocked(true) });
        });
        timers.current.add(dock);
      } else setPillDocked(true);
    },
    [rel],
  );

  // The stack ran out (script or visitor): the calendar widens.
  useEffect(() => {
    if (!entered || wide || deck.length > 0) return;
    // Scroll mode: the scroll widens it, until the visitor takes the scene over.
    if (scroll && !taken.current) return;
    if (locs.some((loc) => loc.kind !== "day")) return;
    widen(motionRef.current);
  }, [entered, wide, deck, locs, widen, scroll]);

  /* ---------- Script and takeover ---------- */

  const hideCursor = useCallback(() => {
    if (cursorEl.current) {
      gsap.killTweensOf(cursorEl.current);
      gsap.set(cursorEl.current, { opacity: 0 });
    }
  }, []);

  const takeOver = useCallback(() => {
    if (taken.current) return;
    taken.current = true;
    squareUpRef.current?.();
    script.current?.kill();
    script.current = null;
    hideCursor();
    // Taken mid-drag: the scripted card goes back to the stack.
    if (cardRefs.current.some((card) => card && "dragging" in card.dataset)) {
      for (const card of cardRefs.current) if (card) delete card.dataset.dragging;
      layoutDeck(deckRef.current, motionRef.current ? 0.4 : 0);
    }
  }, [hideCursor, layoutDeck]);

  /** Everything where the script ends: every post on its day, the calendar wide. */
  const finish = useCallback(
    (animate: boolean) => {
      const duration = animate ? 0.7 : 0;
      deckRef.current.forEach((clip, index) => {
        const call = gsap.delayedCall(animate ? index * 0.08 : 0, () => {
          timers.current.delete(call);
          void flyToDay(clip, FINAL_DAYS[clip] ?? 0, duration);
        });
        timers.current.add(call);
      });
      for (const clip of CLIPS) {
        const loc = locsRef.current[clip];
        if (loc?.kind === "day" && loc.day !== FINAL_DAYS[clip]) movePost(clip, FINAL_DAYS[clip] ?? 0, false);
      }
    },
    [flyToDay, movePost],
  );

  useEffect(() => {
    // Blocks mode only: on desktop the demo follows the scroll (`stageDemo`).
    if (scroll || !entered || !active || !playing || taken.current) return;
    if (locsRef.current.some((loc) => loc.kind !== "stack")) return;
    let tl: gsap.core.Timeline | null = null;
    const start = () => {
      if (tl || taken.current) return;
      if (!scroll && progress.get() === 0) return;
      const root = sceneRef.current;
      const cursor = cursorEl.current;
      if (!root || !cursor) return;
      const pace = PACE[scroll ? "scroll" : "tabs"];
      const timeline = gsap.timeline({ delay: 0.1 });
      tl = timeline;
      script.current = timeline;
      /** The Approve button is pressed and the front card drops into its day. */
      const approve = (at: string | number) => {
        timeline.call(() => setApproving(true), undefined, at);
        timeline.call(
          () => {
            setApproving(false);
            const clip = deckRef.current[0];
            if (clip !== undefined) void flyToDay(clip, PLAN[clip]?.day ?? 0, pace.fly);
          },
          undefined,
          "+=0.16",
        );
      };
      // The first card is approved as soon as the stack has landed; the stack shuffles between some of the others.
      approve(0);
      tl.call(() => rotate(1), undefined, `+=${pace.shuffle}`);
      approve(`+=${pace.next}`);
      approve(`+=${pace.nextLong}`);
      tl.call(() => rotate(1), undefined, `+=${pace.shuffle}`);
      approve(`+=${pace.next}`);
      // The last card: the cursor takes it from the stack and drops it on its day.
      const lastCard = () => {
        const clip = deckRef.current[0];
        return clip === undefined ? null : { clip, card: cardRefs.current[clip] ?? null, day: dayRefs.current[PLAN[clip]?.day ?? 0] ?? null };
      };
      const GRAB = { fx: 0.55, fy: 0.42 };
      tl.add(() => {
        const card = lastCard()?.card;
        const at = pointIn(root, card ?? null, 0.95, 1.05);
        gsap.set(cursor, { x: at.x + 40, y: at.y + 40 });
      }, `+=${pace.cursorIn}`);
      tl.to(cursor, { opacity: 1, duration: 0.25 });
      tl.add(() => {
        gsap.to(cursor, { ...pointIn(root, lastCard()?.card ?? null, GRAB.fx, GRAB.fy), duration: pace.reach, ease: EASE });
      });
      tl.call(
        () => {
          const card = lastCard()?.card;
          if (card) card.dataset.dragging = "";
        },
        undefined,
        `+=${pace.reach + 0.12}`,
      );
      tl.add(() => {
        const last = lastCard();
        if (!last?.card || !last.day) return;
        // Carried over its day at about the size it will land at.
        const d = rel(last.day.getBoundingClientRect());
        const width = d.width * 0.94;
        const height = width * 1.5;
        const to = { left: d.left + (d.width - width) / 2, top: d.top + d.height * 0.12 - height * 0.1, width, height };
        gsap.killTweensOf(last.card);
        gsap.set(last.card, { zIndex: 45 });
        gsap.to(last.card, { ...to, borderRadius: 12, duration: pace.carry, ease: EASE });
        gsap.to(cursor, { x: to.left + width * GRAB.fx, y: to.top + height * GRAB.fy, duration: pace.carry, ease: EASE });
      }, "+=0.1");
      tl.call(
        () => {
          const last = lastCard();
          if (!last) return;
          if (last.card) delete last.card.dataset.dragging;
          void flyToDay(last.clip, PLAN[last.clip]?.day ?? 0, 0.45);
        },
        undefined,
        `+=${pace.carry + 0.06}`,
      );
      tl.to(cursor, { x: "+=50", y: "+=110", opacity: 0, duration: 0.6, ease: EASE }, "+=0.6");
      tl.call(() => {
        script.current = null;
      });
    };
    start();
    const unsubscribe = progress.subscribe(start);
    return () => {
      unsubscribe();
      if (!tl) return;
      tl.kill();
      script.current = null;
      setApproving(false);
      hideCursor();
      // Paused while still here: finish where the script was going.
      if (activeRef.current && !taken.current && gen.current === genAtEnter.current) finish(motionRef.current);
    };
  }, [entered, active, playing, scroll, progress, rotate, flyToDay, rel, hideCursor, finish]);

  /* ---------- Entering and leaving ---------- */

  /** Resets the scene for a fresh pass (or the finished one when nothing may play). */
  const prime = useCallback((finished: boolean) => {
    setDeck(finished ? [] : DECK_START);
    deckRef.current = finished ? [] : DECK_START;
    setDays(finished ? FINAL_DAYS : PLAN.map((plan) => plan.day));
    daysRef.current = finished ? FINAL_DAYS : PLAN.map((plan) => plan.day);
    setWide(finished);
    wideRef.current = finished;
    if (!finished) {
      sceneRef.current?.style.removeProperty("--hp-stack");
      sceneRef.current?.style.removeProperty("--hp-gap");
    }
    setPillDocked(finished);
    setSelected(LAST);
    for (const card of cardRefs.current) if (card) delete card.dataset.placed;
  }, []);

  // Blocks mode: the scene stands alone; cards rise into the stack, posts are already on their days.
  useEffect(() => {
    if (!active || scroll) return;
    const myGen = ++gen.current;
    genAtEnter.current = myGen;
    const fresh = !taken.current;
    const finished = !playingRef.current;
    if (fresh) prime(finished);
    const keepDays = !fresh;
    setTabsEntered(false);
    setLocs(CLIPS.map((clip) => (finished || (keepDays && locsRef.current[clip]?.kind === "day") ? { kind: "day", day: daysRef.current[clip] ?? 0 } : { kind: "stack" })));
    void nextFrame().then(() => {
      if (gen.current !== myGen) return;
      if (pillRef.current) gsap.set(pillRef.current, { ...pillHome(), width: "auto", height: 32, borderRadius: 999, backgroundColor: "#ffffff", color: "#0a0a0a", opacity: 1, y: 0 });
      deckRef.current.forEach((clip, index) => {
        const card = cardRefs.current[clip];
        if (card) gsap.fromTo(card, { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: motionRef.current ? 0.6 : 0, delay: motionRef.current ? index * 0.06 : 0, ease: EASE });
      });
      setTabsEntered(true);
    });
    return () => {
      gen.current++;
      script.current?.kill();
      script.current = null;
      hideCursor();
      setTabsEntered(false);
    };
  }, [active, scroll, prime, pillHome, hideCursor]);

  /* ---------- Scroll mode: the scene follows the scroll ---------- */

  /**
   * Places the stacked cards for the scene position: each between the best clip's box in Clean up (where the clip gives
   * way to them) and its slot in the stack, so the queue fans out of the clip as the scroll arrives and gathers back
   * into it as the scroll leaves. Posts already on a day stay in the calendar and fade with it.
   */
  const fan = useCallback(() => {
    if (!at || !sceneRef.current) return;
    const p = ramp(at.get(), SCENE - 1, SCENE);
    // Every read first, then every write, so the layout is measured once.
    const clip = placeRect(SCENE - 1);
    const from = clip ? rel(clip) : null;
    const geo = stackGeo();
    const home = pillHome();
    if (!geo) return;
    // A fresh queue (the best clip's own card in front) fans out of the clip. Otherwise the clip has its own way in
    // (to its post in the calendar) and what is left of the stack fades in place with the review panel.
    const lead = deckRef.current[0] === BEST;
    // The front card starts placed so that its thumbnail lies exactly on the clip: measured once, the card's frame
    // around its thumbnail is the same at every card size (it is sized on the scene, not on the card).
    const bestCard = cardRefs.current[BEST];
    const bestThumb = bestCard?.querySelector(".hp-card__thumb");
    if (lead && bestCard && bestThumb && !cardFrame.current) {
      const c = bestCard.getBoundingClientRect();
      const t = bestThumb.getBoundingClientRect();
      if (c.height > 0 && t.height > 0) cardFrame.current = { top: t.top - c.top, bottom: c.bottom - t.bottom };
    }
    const frame = cardFrame.current;
    let start: Box | null = from;
    if (lead && from && frame) {
      const height = from.height + frame.top + frame.bottom;
      const width = (height * geo.w) / geo.h;
      start = { left: from.left + from.width / 2 - width / 2, top: from.top - frame.top, width, height };
    }
    // The clip is held on one frame from `TO_QUEUE[0]`; its card fades in over it with that frame and only then
    // (`TO_QUEUE[1]`, the clip gone under it) sets off, the others following from behind it.
    const held = lead && p >= TO_QUEUE[0];
    if (held !== frozenRef.current) {
      frozenRef.current = held;
      holdClipRef.current(held);
    }
    deckRef.current.forEach((entry, index) => {
      const card = cardRefs.current[entry];
      if (!card) return;
      const to = geo.slot(index);
      const go = TO_QUEUE[1] + index * FAN_STEP;
      const e = lead && start ? smooth(ramp(p, go, go + FAN_SPAN)) : 1;
      const a = start ?? to;
      gsap.set(card, {
        left: a.left + (to.left - a.left) * e,
        top: a.top + (to.top - a.top) * e,
        width: a.width + (to.width - a.width) * e,
        height: a.height + (to.height - a.height) * e,
        borderRadius: 16 + 6 * e,
        opacity: !lead ? ramp(p, PANELS.post.review[0], PANELS.post.review[1]) : index === 0 ? ramp(p, TO_QUEUE[0], TO_QUEUE[1] - 0.02) : ramp(p, TO_QUEUE[1] - 0.02, TO_QUEUE[1] + 0.04),
        zIndex: 20 - index,
        scale: 1,
        rotationY: 0,
      });
    });
    const pill = pillRef.current;
    if (pill && !wideRef.current) gsap.set(pill, { ...home, width: "auto", height: 32, borderRadius: 999, backgroundColor: "#ffffff", color: "#0a0a0a", y: 0, opacity: lead ? ramp(p, PILL_AT[0], PILL_AT[1]) : ramp(p, PANELS.post.review[0], PANELS.post.review[1]) });
  }, [at, rel, stackGeo, pillHome]);
  fanRef.current = fan;

  /**
   * Scroll mode, until the visitor takes the scene over: the whole demo as a function of its progress (`demo`, or
   * `force`). Which posts are still stacked, in flight or on their day, what the review panel shows, whether the
   * calendar has widened: all follow from it, so scrolling back undoes each step. Cards in flight are placed between
   * the stack's front slot and their post's place in the calendar; the cards behind move up as it leaves.
   */
  const stageDemo = useCallback(
    (force?: number) => {
      const scene = sceneRef.current;
      if (!scroll || taken.current || !scene) return;
      const d = force ?? demo?.get() ?? 0;
      const ts = DECK_START.map((_, i) => ramp(d, FLIGHT_AT + i * FLIGHT_STEP, FLIGHT_AT + i * FLIGHT_STEP + FLIGHT_SPAN));
      const tOf = (clip: number) => ts[DECK_START.indexOf(clip)] ?? 0;

      // What React draws: each post's place, the stack's order, the post under review, the widened calendar. Rendered as
      // a transition, in slices between frames, so a step of the demo never holds the scroll up; the cards are placed
      // below with whatever is mounted, and again once the render lands (the layout effect above).
      const nextLocs: Loc[] = CLIPS.map((clip) => {
        const t = tOf(clip);
        const day = PLAN[clip]?.day ?? 0;
        return t >= 1 ? { kind: "day", day } : t > 0 ? { kind: "fly", day } : { kind: "stack" };
      });
      const nextDeck = DECK_START.filter((clip) => tOf(clip) <= 0);
      const leaving = [...DECK_START].reverse().find((clip) => tOf(clip) > 0) ?? LAST;
      const approvingNow = ts.some((t) => t > 0 && t < 0.15);
      const wideNow = d >= WIDEN[0];
      const dockedNow = d >= 1;
      const key = `${nextLocs.map((loc) => loc.kind[0]).join("")}:${approvingNow}:${wideNow}:${dockedNow}`;
      if (key !== stagedKey.current) {
        stagedKey.current = key;
        locsRef.current = nextLocs;
        deckRef.current = nextDeck;
        daysRef.current = PLAN.map((plan) => plan.day);
        wideRef.current = wideNow;
        const planDays = daysRef.current;
        startTransition(() => {
          setLocs(nextLocs);
          setDeck(nextDeck);
          setDays((prior) => (prior.every((day, clip) => day === planDays[clip]) ? prior : planDays));
          setSelected(leaving);
          setApproving(approvingNow);
          setWide(wideNow);
          setPillDocked(dockedNow);
        });
      }

      // Every read first, then every write.
      const geo = stackGeo();
      const w = smooth(ramp(d, WIDEN[0], WIDEN[1]));
      const stack = stackRef.current;
      const pill = pillRef.current;
      if (w <= 0) {
        if (wideBase.current) {
          wideBase.current = null;
          scene.style.removeProperty("--hp-stack");
          scene.style.removeProperty("--hp-gap");
        }
      } else if (!wideBase.current && stack && pill) {
        scene.style.removeProperty("--hp-stack");
        scene.style.removeProperty("--hp-gap");
        gsap.set(pill, { ...pillHome(), width: "auto", height: 32 });
        wideBase.current = { stack: stack.offsetWidth, gap: Number.parseFloat(getComputedStyle(scene).columnGap) || 0, pill: rel(pill.getBoundingClientRect()) };
      }
      const queue = w > 0 && queueRef.current ? rel(queueRef.current.getBoundingClientRect()) : null;
      const home = pillHome();
      const front = geo?.slot(0);
      const placed: { card: HTMLElement; box: Box; t: number; z: number }[] = [];
      if (geo && front) {
        // Posts gone from the stack so far: the one in flight counts by how far it has gone, so the rest move up with it.
        let gone = 0;
        DECK_START.forEach((clip, i) => {
          const t = ts[i] ?? 0;
          const card = cardRefs.current[clip];
          if (t < 1 && card) {
            if (t <= 0) {
              const slot = Math.max(0, i - gone);
              const k = slot - Math.floor(slot);
              placed.push({ card, box: mixBox(geo.slot(Math.floor(slot)), geo.slot(Math.ceil(slot)), k), t: 0, z: 20 - i });
            } else {
              const post = postRefs.current[clip];
              placed.push({ card, box: mixBox(front, post ? rel(post.getBoundingClientRect()) : front, smooth(t)), t, z: 40 });
            }
          }
          gone += smooth(t);
        });
      }
      for (const { card, box, t, z } of placed) {
        const { front: face, post } = facesOf(card);
        // The platform card becomes the calendar post in the middle of its flight.
        const turned = ramp(t, 0.3, 0.65);
        gsap.set(card, { ...box, borderRadius: 22 - 14 * smooth(t), opacity: 1, zIndex: z, scale: 1, rotationY: 0 });
        gsap.set(face, { opacity: 1 - turned });
        gsap.set(post, { opacity: turned });
      }
      // The review panel's own clip opens with the widening (publish.css reads `--hp-w` while the scroll stages the scene).
      const shownW = w.toFixed(3);
      if (shownW !== wideShown.current || !("staged" in scene.dataset)) {
        wideShown.current = shownW;
        scene.dataset.staged = "";
        scene.style.setProperty("--hp-w", shownW);
      }
      const base = wideBase.current;
      if (base && w > 0) {
        scene.style.setProperty("--hp-stack", `${(base.stack * (1 - w)).toFixed(2)}px`);
        scene.style.setProperty("--hp-gap", `${(base.gap * (1 - w)).toFixed(2)}px`);
      }
      if (pill) {
        if (base && queue && w > 0) {
          gsap.set(pill, {
            ...mixBox(base.pill, queue, w),
            y: 0,
            opacity: 1,
            borderRadius: 999 + (10 - 999) * w,
            backgroundColor: gsap.utils.interpolate("#ffffff", "#232323", w),
            color: gsap.utils.interpolate("#0a0a0a", "#f2f2f2", w),
          });
        } else gsap.set(pill, { ...home, width: "auto", height: 32, borderRadius: 999, backgroundColor: "#ffffff", color: "#0a0a0a", y: 0, opacity: 1 });
      }
    },
    [scroll, demo, rel, stackGeo, pillHome],
  );
  stageRef.current = stageDemo;

  /**
   * Every card is either in the stack or its day's post: a card caught on its way to a day (it left the deck when it
   * set off) is that day's post now, so no card is ever left hanging between the two.
   */
  const settleCards = useCallback(() => {
    const next: Loc[] = CLIPS.map((clip) => {
      const loc = locsRef.current[clip];
      if (loc?.kind === "day") return loc;
      return deckRef.current.includes(clip) ? { kind: "stack" } : { kind: "day", day: daysRef.current[clip] ?? 0 };
    });
    if (next.every((loc, clip) => loc.kind === locsRef.current[clip]?.kind)) return;
    locsRef.current = next;
    setLocs(next);
  }, []);

  // The visitor takes over while the scroll has the demo part-way: a post in flight is on its day, a half-widened
  // calendar is wide (or not yet), the rest of the stack stands in its slots. From here the scene is the visitor's.
  squareUpRef.current = () => {
    if (!scroll) return;
    settleCards();
    const scene = sceneRef.current;
    if (scene) {
      delete scene.dataset.staged;
      scene.style.removeProperty("--hp-w");
      wideShown.current = "";
    }
    if (wideBase.current && scene) {
      if (wideRef.current) {
        scene.style.setProperty("--hp-stack", "0px");
        scene.style.setProperty("--hp-gap", "0px");
        setPillDocked(true);
      } else {
        scene.style.removeProperty("--hp-stack");
        scene.style.removeProperty("--hp-gap");
      }
      wideBase.current = null;
    }
    layoutDeck(deckRef.current, 0);
  };

  /**
   * The scroll moves on: nothing here may keep running on its own clock. Everything in motion ends where it was going,
   * at once (a flying card is its day's post, a widening calendar is wide, a sliding post is on its day), calls still
   * to come are dropped, and the scroll takes the stack.
   */
  const unsettle = useCallback(() => {
    gen.current++;
    script.current?.kill();
    script.current = null;
    setApproving(false);
    hideCursor();
    for (const call of timers.current) call.kill();
    timers.current.clear();
    for (const card of cardRefs.current) {
      if (!card) continue;
      const { front, post } = facesOf(card);
      gsap.killTweensOf([card, front, post].filter(Boolean));
      gsap.set(front, { opacity: 1 });
      gsap.set(post, { opacity: 0 });
      delete card.dataset.dragging;
    }
    for (const post of postRefs.current) {
      if (!post || !gsap.isTweening(post)) continue;
      gsap.killTweensOf(post);
      gsap.set(post, { clearProps: "transform" });
    }
    if (wideRef.current) {
      const scene = sceneRef.current;
      if (scene) {
        gsap.killTweensOf(scene);
        scene.style.setProperty("--hp-stack", "0px");
        scene.style.setProperty("--hp-gap", "0px");
      }
      if (pillRef.current) gsap.killTweensOf(pillRef.current);
      setPillDocked(true);
    }
    settleCards();
  }, [hideCursor, settleCards]);

  // Coming into view: a fresh pass (or the finished calendar when nothing may play); after a visitor's changes, what
  // they left.
  useLayoutEffect(() => {
    if (!scroll || !present) return;
    // Untouched by the visitor: the demo's start (the scroll stages it from there, `stageDemo`).
    const fresh = !taken.current;
    stagedKey.current = "";
    if (fresh) prime(false);
    const next: Loc[] = CLIPS.map((clip) => (!fresh && locsRef.current[clip]?.kind === "day" ? { kind: "day", day: daysRef.current[clip] ?? 0 } : { kind: "stack" }));
    setLocs(next);
    locsRef.current = next;
    if (!fresh) {
      const stacked = CLIPS.filter((clip) => next[clip]?.kind === "stack");
      const kept = deckRef.current.filter((clip) => stacked.includes(clip));
      const order = [...kept, ...stacked.filter((clip) => !kept.includes(clip))];
      setDeck(order);
      deckRef.current = order;
    }
    return () => {
      gen.current++;
    };
  }, [scroll, present, prime]);

  // While the scroll is on its way here (or back), the stack follows it; once the scene rests the cards are the
  // script's and the visitor's.
  const staged = scroll && present && Boolean(pin && box);
  // Once the best clip's post stands in the calendar, that post is the clip's place in this scene: scrolling back, the
  // clip comes out of its own post (`driveDeck`), whatever the rest of the queue has done.
  const bestPosted = locs[BEST]?.kind === "day";
  // biome-ignore lint/correctness/useExhaustiveDependencies: `box` re-registers the place when the frame resizes
  useLayoutEffect(() => {
    if (!staged || !bestPosted) return;
    setPlace(SCENE, { el: () => postRefs.current[BEST]?.querySelector(".hp-face__thumb") ?? null, radius: 6 });
    return () => setPlace(SCENE, null);
  }, [staged, bestPosted, box]);

  // The frame resized while the scroll is between two scenes: the stack follows the new geometry.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `box` is the trigger
  useEffect(() => {
    cardFrame.current = null;
    if (!staged || enteredRef.current) return;
    const frame = requestAnimationFrame(() => fanRef.current?.());
    return () => cancelAnimationFrame(frame);
  }, [staged, box]);

  useEffect(() => {
    if (!staged || !at) return;
    let rested = at.get() >= SCENE;
    const follow = () => {
      const x = at.get();
      const p = ramp(x, SCENE - 1, SCENE);
      // A fresh queue: the review panel stands clear of the cards and comes first; the calendar's header lies under
      // their way to the stack, so it fades in once they have fanned past it. With the best clip on its way to its post
      // in the calendar, both wait until it has passed them.
      const panels = placeRect(SCENE) ? PANELS.post : PANELS.fan;
      fadeTo(sceneRef.current?.querySelector<HTMLElement>(".hp-review"), ramp(p, panels.review[0], panels.review[1]));
      fadeTo(calRef.current, ramp(p, panels.calendar[0], panels.calendar[1]));
      const rest = x >= SCENE;
      // The visitor's own changes may still be moving when the scroll leaves: they end at once.
      if (rested && !rest && taken.current) unsettle();
      rested = rest;
      if (rest) stageDemo();
      else {
        // On the way here (or back) the demo is at its start and the stack follows the scroll.
        stageDemo(0);
        fan();
      }
    };
    follow();
    const offAt = at.subscribe(follow);
    const offDemo = demo?.subscribe(follow);
    return () => {
      offAt();
      offDemo?.();
    };
  }, [staged, at, demo, fan, unsettle, stageDemo]);

  // The scene rests after the visitor took it over: the cards stand where the visitor left them.
  useEffect(() => {
    if (!scroll || !entered || !taken.current) return;
    genAtEnter.current = gen.current;
    settleCards();
    layoutDeck(deckRef.current, 0);
    if (pillRef.current && !wideRef.current) gsap.set(pillRef.current, { opacity: 1 });
  }, [scroll, entered, layoutDeck, settleCards]);

  // While the scene rests, a card that has left the stack but is not moving (its flight was cut off) is put on its day:
  // checked twice, a second apart, so a flight about to start is left alone.
  useEffect(() => {
    if (!entered) return;
    let idle = new Set<number>();
    const timer = window.setInterval(() => {
      // Scroll mode, untouched: the scroll places every card (a card half-way to its day is meant to be there).
      if (scroll && !taken.current) return;
      const now = new Set<number>();
      for (const clip of CLIPS) {
        const card = cardRefs.current[clip];
        if (card && !deckRef.current.includes(clip) && !gsap.isTweening(card) && !("dragging" in card.dataset)) now.add(clip);
      }
      if ([...now].some((clip) => idle.has(clip))) settleCards();
      idle = now;
    }, 1000);
    return () => window.clearInterval(timer);
  }, [entered, scroll, settleCards]);

  // Resize: settled cards follow their slots.
  useEffect(() => {
    if (!entered || !box) return;
    layoutDeck(deckRef.current, 0);
  }, [box, entered, layoutDeck]);

  /* ---------- Visitor: dragging and keys ---------- */

  const drag = useRef<{ clip: number; kind: "card" | "post"; x0: number; y0: number; moved: boolean; origin: Box } | null>(null);

  const dayAt = (clientX: number, clientY: number): number | null => {
    for (let day = 0; day < WEEK.length; day++) {
      const r = dayRefs.current[day]?.getBoundingClientRect();
      if (r && clientX >= r.left && clientX <= r.right && clientY >= r.top - 40 && clientY <= r.bottom) return day;
    }
    return null;
  };

  const onDown = (clip: number, kind: "card" | "post") => (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    drag.current = { clip, kind, x0: event.clientX, y0: event.clientY, moved: false, origin: rel(el.getBoundingClientRect()) };
  };

  const onMove = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = event.clientX - d.x0;
    const dy = event.clientY - d.y0;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    const el = event.currentTarget;
    el.dataset.dragging = "";
    if (d.kind === "card") gsap.set(el, { left: d.origin.left + dx, top: d.origin.top + dy, zIndex: 45 });
    else gsap.set(el, { x: dx, y: dy });
  };

  const onUp = (event: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const el = event.currentTarget;
    delete el.dataset.dragging;
    if (!d.moved) {
      if (d.kind === "card") rotate(deckRef.current.indexOf(d.clip));
      else setSelected(d.clip);
      return;
    }
    const day = dayAt(event.clientX, event.clientY);
    if (d.kind === "card") {
      if (day === null) layoutDeck(deckRef.current, motionRef.current ? 0.4 : 0);
      else void flyToDay(d.clip, day, motionRef.current ? 0.45 : 0);
      return;
    }
    if (day === null || day === daysRef.current[d.clip]) gsap.to(el, { x: 0, y: 0, duration: motionRef.current ? 0.35 : 0, ease: EASE, clearProps: "transform" });
    else movePost(d.clip, day, true);
  };

  const onPostKey = (clip: number) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const day = (daysRef.current[clip] ?? 0) + step;
    if (day < 0 || day >= WEEK.length) return;
    movePost(clip, day, true);
  };

  /* ---------- Render ---------- */

  // The typed bar names the post under review (the queue's front card, then the selected post).
  const sayClip = deck[0] ?? selected;
  const sayDay = days[sayClip];
  useEffect(() => {
    const plan = PLAN[sayClip];
    if (!plan) return;
    say(`Schedule: ${PLATFORMS[plan.platform].name}, ${WEEK[sayDay ?? plan.day]?.short ?? ""} ${plan.time}`);
  }, [say, sayClip, sayDay]);

  const setCursor = (node: HTMLSpanElement | null) => {
    cursorEl.current = node;
  };

  // A scene mounted already wide (finished, or back to a finished calendar) starts without the stack's room.
  const setScene = (node: HTMLDivElement | null) => {
    sceneRef.current = node;
    if (node && wideRef.current) {
      node.style.setProperty("--hp-stack", "0px");
      node.style.setProperty("--hp-gap", "0px");
    }
  };

  const stackCount = deck.length;
  const reviewClip = deck[0] ?? selected;
  const scene = (
    <div
      ref={setScene}
      className={scroll ? "hk-scene hp" : "hp hp--tabs"}
      data-wide={wide ? "" : undefined}
      style={scroll && box ? { ...boxStyle(box), visibility: present ? undefined : "hidden", pointerEvents: entered ? undefined : "none" } : undefined}
      onPointerDownCapture={takeOver}
      onKeyDownCapture={(event) => {
        if (event.key !== "Tab") takeOver();
      }}
    >
      <div ref={stackRef} className="hp__stack" aria-hidden={stackCount === 0 ? true : undefined} />
      <Review
        clip={reviewClip}
        day={days[reviewClip] ?? 0}
        onDay={locs[reviewClip]?.kind === "day"}
        position={stackCount > 0 ? CLIPS.length - stackCount + 1 : null}
        approving={approving}
        onApprove={
          stackCount > 0
            ? () => {
                takeOver();
                const clip = deckRef.current[0];
                if (clip !== undefined) void flyToDay(clip, daysRef.current[clip] ?? 0, motionRef.current ? 0.75 : 0);
              }
            : undefined
        }
      />
      <div ref={calRef} className="hp-cal">
        <div className="hp-cal__head">
          <div className="hp-cal__nav">
            <span className="hp-cal__group">
              <span className="hp-cal__btn" aria-hidden="true">
                <Icon name="chevronLeft" size={17} />
              </span>
              <span className="hp-cal__btn hp-cal__btn--text">Today</span>
              <span className="hp-cal__btn" aria-hidden="true">
                <Icon name="chevronRight" size={17} />
              </span>
            </span>
            <span className="hp-cal__label">{WEEK_LABEL}</span>
          </div>
          <span ref={queueRef} className="hp-cal__queue" data-shown={pillDocked ? "" : undefined}>
            <Icon name="inbox" size={16} />
            Queue
          </span>
        </div>
        <div className="hp-cal__grid">
          {WEEK.map((day) => (
            <span key={day.short} className="hp-cal__weekday">
              {day.short}
            </span>
          ))}
          {WEEK.map((day, dayIndex) => (
            <div
              key={day.long}
              ref={(node) => {
                dayRefs.current[dayIndex] = node;
              }}
              className="hp-day"
              data-today={dayIndex === TODAY ? "" : undefined}
              data-past={dayIndex < TODAY ? "" : undefined}
            >
              <span className="hp-day__head">
                <span className="hp-day__num" aria-current={dayIndex === TODAY ? "date" : undefined}>
                  {day.date}
                </span>
                {dayIndex === TODAY ? <span className="hp-day__today">Today</span> : null}
              </span>
              {WEEK_POSTS.filter((post) => post.day === dayIndex).map((post) => (
                <div key={post.title} className="hp-post hp-post--fixed" data-posted={post.posted ? "" : undefined}>
                  <PostFace poster={post.poster} title={post.title} platform={post.platform} time={post.time} posted={post.posted} />
                </div>
              ))}
              {CLIPS.filter((clip) => {
                const loc = locs[clip];
                return (loc?.kind === "day" && loc.day === dayIndex) || (loc?.kind === "fly" && loc.day === dayIndex);
              }).map((clip) => {
                const plan = PLAN[clip] as PostPlan;
                const flying = locs[clip]?.kind === "fly";
                return (
                  <button
                    key={clip}
                    ref={(node) => {
                      postRefs.current[clip] = node;
                    }}
                    type="button"
                    className="hp-post"
                    data-placeholder={flying ? "" : undefined}
                    data-selected={stackCount === 0 && reviewClip === clip ? "" : undefined}
                    tabIndex={flying ? -1 : 0}
                    aria-label={`${PLATFORMS[plan.platform].name} post, ${WEEK[dayIndex]?.long} ${plan.time}: ${HERO_CLIPS[clip]?.title}. Arrow keys move it to another day.`}
                    onPointerDown={onDown(clip, "post")}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    onKeyDown={onPostKey(clip)}
                    onClick={() => setSelected(clip)}
                  >
                    <QueuedFace clip={clip} />
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="hp__cards">
        {CLIPS.filter((clip) => locs[clip]?.kind !== "day").map((clip) => {
          const plan = PLAN[clip] as PostPlan;
          const platform = PLATFORMS[plan.platform];
          const clipData = HERO_CLIPS[clip];
          const stacked = locs[clip]?.kind === "stack";
          return (
            <button
              key={clip}
              ref={(node) => {
                cardRefs.current[clip] = node;
              }}
              type="button"
              className="hp-card"
              tabIndex={stacked ? 0 : -1}
              aria-label={`${platform.name} post for ${clipData?.title}, ${WEEK[days[clip] ?? 0]?.long} ${plan.time}. Bring to front, or drag onto a day.`}
              onPointerDown={stacked ? onDown(clip, "card") : undefined}
              onPointerMove={stacked ? onMove : undefined}
              onPointerUp={stacked ? onUp : undefined}
              onPointerCancel={stacked ? onUp : undefined}
              onKeyDown={(event) => {
                if (stacked && (event.key === "Enter" || event.key === " ")) {
                  event.preventDefault();
                  rotate(deckRef.current.indexOf(clip));
                }
              }}
            >
              <span className="hp-card__front" style={{ background: platform.card, color: platform.ink }}>
                <span className="hp-card__thumb" style={{ backgroundImage: `url(${clipData?.poster})` }}>
                  {clip === BEST && scroll ? <canvas ref={liveRef} className="hp-card__live" /> : null}
                </span>
                <span className="hp-card__meta">
                  <span className="hp-card__mark">
                    <PlatformIcon id={platform.glyph} on="light" />
                  </span>
                  <span className="hp-card__handle">{HANDLE}</span>
                </span>
              </span>
              <span className="hp-card__post">
                <QueuedFace clip={clip} />
              </span>
            </button>
          );
        })}
        <div ref={pillRef} className="hp-pill" data-gone={pillDocked ? "" : undefined} aria-hidden="true">
          <Icon name="inbox" size={16} />
          <span>{stackCount > 0 ? `Queue · ${stackCount} to review` : "Queue"}</span>
        </div>
      </div>
      <Cursor cursorRef={setCursor} />
    </div>
  );

  if (!scroll) return active ? scene : null;
  if ((!present && !mounted) || !pin || !box) return null;
  return (
    <SceneLayer pin={pin} z="over">
      {scene}
    </SceneLayer>
  );
}

/**
 * The calendar's post (calendar-screen.tsx week view) as a card: the clip's 9:16 thumbnail with its platform mark, then
 * the title. The time is read out only; on screen it shows once, in the review panel.
 */
function PostFace({ poster, title, platform: id, time, posted = false }: { poster?: string; title?: string; platform: keyof typeof PLATFORMS; time: string; posted?: boolean }) {
  const platform = PLATFORMS[id];
  return (
    <span className="hp-face">
      <span className="hp-face__thumb" style={{ backgroundImage: poster ? `url(${poster})` : undefined }}>
        {/* The platform's own logo over the picture: TikTok and X on a black plate (`socialLogoNeedsPlate`). */}
        <span className="hp-face__tile" data-plate={socialLogoNeedsPlate(platform.glyph) ? "" : undefined}>
          <PlatformIcon id={platform.glyph} />
        </span>
      </span>
      <span className="lp-sr">{posted ? `Posted at ${time}. ` : `${time}. `}</span>
      <span className="hp-face__title">{title}</span>
    </span>
  );
}

/** A queued clip's post. */
function QueuedFace({ clip }: { clip: number }) {
  const plan = PLAN[clip] as PostPlan;
  const data = HERO_CLIPS[clip];
  return <PostFace poster={data?.poster} title={data?.shortTitle} platform={plan.platform} time={plan.time} />;
}

/**
 * The review panel beside the stack: the post at the front of the queue, as it will go out (platform, account, day and
 * time, the composer's Description field with the caption written for that platform) with its Approve button, which schedules it. Once the queue is empty
 * it widens over the stack's place and shows the selected post with its thumbnail.
 */
function Review({
  clip,
  day,
  onDay,
  position,
  approving,
  onApprove,
}: {
  clip: number;
  day: number;
  onDay: boolean;
  /** Its place in the queue (1-based), or null once the queue is empty. */
  position: number | null;
  approving: boolean;
  onApprove?: () => void;
}) {
  const plan = PLAN[clip] as PostPlan;
  const platform = PLATFORMS[plan.platform];
  const data = HERO_CLIPS[clip];
  const caption = CAPTIONS[clip] ?? "";
  return (
    <div className="hp-review">
      <span className="hp-review__thumb" style={{ backgroundImage: `url(${data?.poster})` }} aria-hidden="true" />
      <div key={clip} className="hp-review__body">
        {/* While the queue lasts: which post this is. Once it is empty the panel shows the selected post, unlabelled. */}
        {position === null ? null : (
          <p className="hp-review__head">
            <span>Review before it goes out</span>
            <span className="hp-review__count">
              {position} of {CLIPS.length}
            </span>
          </p>
        )}
        <p className="hp-review__account">
          <span className="hp-review__platform">{platform.name}</span>
          <span className="hp-review__handle">{HANDLE}</span>
        </p>
        <p className="hp-review__title">{data?.shortTitle}</p>
        {/* The composer's Description field: the caption written for this platform and its count against the limit. */}
        <div className="hp-review__field">
          <span className="hp-review__label">Description</span>
          <p className="hp-review__caption">{caption}</p>
          <span className="hp-review__chars">
            {caption.length}/{platform.limit}
          </span>
        </div>
        <div className="hp-review__foot">
          <span className="hp-review__when">
            <Icon name="calendar" size={16} />
            {WEEK[day]?.long} · {plan.time}
          </span>
          {onApprove && !onDay ? (
            <button type="button" className="hp-review__approve" data-pressed={approving ? "" : undefined} onClick={onApprove}>
              Approve and schedule
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
