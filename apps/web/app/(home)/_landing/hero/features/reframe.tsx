"use client";

import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EASE, fadeTo, gsap, LEAVE_MS, ramp, smooth, useAt } from "../motion";
import type { FeatureContext } from "../stage";
import { type CursorScript, cursorScript, StageCursor } from "./cursor-script";
import {
  CROPS,
  FRAME_H,
  FRAME_TOP,
  FRAME_W,
  HOME_X,
  type Host,
  LAYOUT_GROUPS,
  LAYOUTS,
  type LayoutChoice,
  layersOf,
  speakerAt,
  speakerCount,
  type TemplateLayer,
  WIDE,
} from "./reframe-layouts";
import { boxStyle, cursorAlong, frameBoxOf, pointIn } from "./scene-kit";
import { bestClipIndex, COME_BACK, GIVE_WAY, sceneOf, setPlace } from "./slot-pose";
import "./reframe.css";

/** This scene's number in the scene position (`features-section.tsx`). */
const SCENE = 2;
/** The layer shows while the scroll is anywhere between Caption and Clean up; the script runs while the scene rests. */
const LIVE = (x: number) => x > SCENE - 1 && x < SCENE + 1;
const REST = (x: number) => x === SCENE;
/**
 * The result is on screen for this part of the scene position: from just before the arriving clip gives way to it
 * (`GIVE_WAY` in slot-pose.ts) until just after the clip has come back over it (`COME_BACK`).
 */
const RESULT_ON = (x: number) => x >= SCENE - 0.14 && x <= SCENE + 0.14;
/**
 * Within this far of rest (in scene position) the result shows the layout picked; beyond it, the arriving clip's own
 * picture (the left host, full frame). Between the two it changes with the scroll, so the clip only ever gives way to,
 * or comes back over, its own picture.
 */
const BLEND = [0.005, 0.05] as const;
/* Scroll mode, while the scene rests: the demo follows the scroll (`demo`, 0 to 1). The Layout list scrolls to the
   script's pick over `LIST`, the cursor picks it at `PICK_AT`, and the result changes to it over `CHANGE`. */
const LIST = [0.12, 0.28] as const;
const PICK_AT = 0.4;
const CHANGE = [0.4, 0.7] as const;
/** Once the scene rests the result stays on the arriving clip's host this long before the frame follows whoever talks, ms. */
const ARRIVE_HOLD_MS = 1600;
/** The result's corner radius, px (reframe.css). */
const RADIUS_RESULT = 20;
const START: LayoutChoice["id"] = "auto";
const SCRIPT_PICK = "stacked";

type Layer = { left: number; top: number; width: number; height: number };
type Box = { x: number; y: number; w: number; h: number; o: number };
type LayerKey = "src" | "left" | "right" | "manual";

const choiceOf = (id: string) => LAYOUTS.find((choice) => choice.id === id) ?? (LAYOUTS[1] as LayoutChoice);
const clampX = (x: number) => Math.min(1 - FRAME_W, Math.max(0, x));

/**
 * Reframe. As the scroll comes from Caption, the best clip crosses to the result's place and gives way to it
 * (`driveDeck`), and the wide source with its 9:16 frame and the Studio's Layout panel fade in beside it;
 * all of it follows the scroll, and so does the scene's demo while it rests (in blocks mode a script plays it). On Auto the frame glides to
 * whoever talks and the result cuts between the two host crops, in sync with the wide shot. The cursor then picks
 * Stacked and the result becomes both hosts, one above the other. The visitor can pick any layout and drag the frame.
 */
export function ReframePanel({ wall, progress, at, demo, phase, mode, playing, say }: FeatureContext) {
  const [layer, setLayer] = useState<Layer | null>(null);
  const live = useAt(mode === "scroll" ? at : null, LIVE);
  /** The scene rests: its script may run. */
  const entered = useAt(mode === "scroll" ? at : null, REST);
  const [taken, setTaken] = useState(false);
  const [choice, setChoice] = useState<string>(START);
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  /** Set by the view: what the scroll controls in it (see `ViewHandle`). */
  const alignRef = useRef<ViewHandle | null>(null);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  /** Scroll mode: re-reads the scene position and the demo (set by the listener below). */
  const followRef = useRef<(() => void) | null>(null);
  const takenRef = useRef(false);
  const doneRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const wideRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLSpanElement>(null);
  const scriptRef = useRef<CursorScript | null>(null);
  const scene = sceneOf(wall);
  const active = phase === "active";

  const measure = useCallback((): Layer | null => {
    const pin = sceneOf(wall);
    return pin ? frameBoxOf(pin) : null;
  }, [wall]);

  // Scroll mode: the scene layer mounts ahead of its step (once the page is idle, or at once if the step is already
  // current) and stays mounted, hidden, so a step change never waits for it to render.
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

  // Scroll mode: the result's box is where the best clip stands while this scene rests (`driveDeck` moves it there and
  // fades it out over the result).
  const layerReady = layer !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `layer` re-registers the place when the frame resizes
  useLayoutEffect(() => {
    if (mode !== "scroll" || !wall || !layerReady) return;
    setPlace(SCENE, { el: () => rootRef.current?.querySelector(".hrf__result") ?? null, radius: RADIUS_RESULT });
    return () => setPlace(SCENE, null);
  }, [mode, wall, layerReady, layer]);

  const heroVideo = useCallback(() => (wall ? (wall.clips[bestClipIndex(wall)]?.el.querySelector("video") ?? null) : null), [wall]);

  // Scroll mode: the scene follows the scroll. The best clip is the left host's crop of this same shot (hero-data.ts),
  // and the result is that same picture whenever the clip is over it: away from rest the result shows the left host full
  // frame whatever layout is picked (`BLEND`), and the two videos are kept at the same second (`lead`).
  useEffect(() => {
    if (mode !== "scroll" || !wall || !at || !layerReady) return;
    let lead: "clip" | "shot" = "shot";
    followRef.current = () => follow();
    /** Where the Layout list stops to show the script's pick (measured once per mount of the layer). */
    let listTop: number | null = null;
    const follow = () => {
      const x = at.get();
      const root = rootRef.current;
      // The wide source and the panel: in once the clip is past them, out before it sets off for Clean up. The result:
      // on from just before the clip gives way to it until just after the clip has come back over it.
      const sides = ramp(x, SCENE - 0.2, SCENE - 0.06) * (1 - ramp(x, SCENE, SCENE + 0.14));
      fadeTo(root?.querySelector<HTMLElement>(".hrf__wide"), sides);
      fadeTo(root?.querySelector<HTMLElement>(".hrf__panel"), sides);
      fadeTo(root?.querySelector<HTMLElement>(".hrf__result"), ramp(x, SCENE - 0.14, SCENE - 0.12) * (1 - ramp(x, SCENE + 0.12, SCENE + 0.14)));
      // Once the panel is out of sight its list goes back to the top for the next visit.
      if (sides === 0 && scrollRef.current && !takenRef.current && scrollRef.current.scrollTop !== 0) {
        scrollRef.current.scrollTop = 0;
        scrollRef.current.style.removeProperty("padding-bottom");
      }
      const view = alignRef.current;
      if (!view) return;
      const away = 1 - ramp(Math.abs(x - SCENE), BLEND[0], BLEND[1]);
      // Until the visitor takes the scene over, its demo follows the scroll: the list scrolls to the script's pick, the
      // cursor picks it, and the result changes to it, each as a function of the demo's progress.
      let changed = 1;
      if (!takenRef.current && demo) {
        const d = demo.get();
        const pick = d >= PICK_AT ? SCRIPT_PICK : START;
        if (pick !== choiceRef.current) {
          choiceRef.current = pick;
          setChoice(pick);
        }
        if (pick === SCRIPT_PICK) changed = smooth(ramp(d, CHANGE[0], CHANGE[1]));
        const box = scrollRef.current;
        const card = root?.querySelector(`[data-layout="${SCRIPT_PICK}"]`) ?? null;
        if (root && box && card) {
          if (listTop === null && d > 0) listTop = scrollStop(box, card) ?? 0;
          const scrolled = Math.round((listTop ?? 0) * smooth(ramp(d, LIST[0], LIST[1])));
          if (box.scrollTop !== scrolled) box.scrollTop = scrolled;
          const art = pointIn(root, card.querySelector(".hrf__art") ?? card, 0.62, 0.6);
          cursorAlong(cursorRef.current, d, [
            { at: 0.05, x: art.x - 60, y: art.y + 140 },
            { at: PICK_AT, ...art },
            { at: 0.56, ...art },
            { at: 0.66, x: art.x + 50, y: art.y + 110 },
          ]);
        }
      }
      view.blend(away * changed);
      // Which video keeps time for the other. While the clip is on screen and the result is not, the clip does (the
      // result joins it, unseen); once the clip has given way, the shot does (the clip keeps playing unseen under the
      // result, in step), until the clip is back and the result is gone again.
      const clipShown = x < SCENE ? 1 - ramp(x, SCENE - 1 + GIVE_WAY[0], SCENE - 1 + GIVE_WAY[1]) : ramp(x, SCENE + COME_BACK[0], SCENE + COME_BACK[1]);
      if (clipShown <= 0.001) lead = "shot";
      else if (!RESULT_ON(x)) lead = "clip";
      // From half-way into Caption: the shot is brought to the clip's second while still paused, so it is already in
      // step when the scroll moves on and it starts to play.
      view.lead(x > SCENE - 1.6 && x < SCENE + 1 ? lead : null);
      // The result stays on the arriving clip's host (the frame does not wander to the other speaker by itself) until
      // the visitor takes the scene over; then, once it has rested a beat, Auto follows whoever talks.
      if (!takenRef.current) view.hold(true);
      else if (x === SCENE) view.hold(false);
      else if (!RESULT_ON(x)) view.hold(true);
    };
    follow();
    const offAt = at.subscribe(follow);
    const offDemo = demo?.subscribe(follow);
    return () => {
      offAt();
      offDemo?.();
      followRef.current = null;
    };
  }, [mode, wall, at, demo, layerReady]);

  // Scroll mode: a layout the scroll picks takes its place at once (the scroll, not a glide, changes the result).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `choice` is the trigger
  useLayoutEffect(() => {
    if (mode === "scroll" && !takenRef.current) alignRef.current?.settle();
  }, [mode, choice]);

  // The scroll moves on: a layout glide still running ends where it was going (nothing keeps its own clock).
  useEffect(() => {
    if (mode === "scroll" && !entered) alignRef.current?.settle();
  }, [mode, entered]);

  // Back before the section engages: the script re-arms and Auto is picked again.
  useEffect(() => {
    if (phase !== "before") return;
    // Once the scene has faded out, so the result never changes layout on its way off.
    const timer = window.setTimeout(() => {
      takenRef.current = false;
      doneRef.current = false;
      setTaken(false);
      setChoice(START);
    }, LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);

  // The script: a beat on Auto (the frame follows the talk), then the cursor picks Stacked.
  const ready = mode === "scroll" ? entered : true;
  useEffect(() => {
    // Blocks mode only: on desktop the demo follows the scroll (the listener above).
    if (mode === "scroll" || !active || !playing || !ready) return;
    let script: CursorScript | null = null;
    const start = () => {
      if (script || takenRef.current || doneRef.current) return;
      if (mode === "tabs" && progress.get() === 0) return;
      const root = rootRef.current;
      const cursor = cursorRef.current;
      if (!root || !cursor) return;
      const card = () => root.querySelector(`[data-layout="${SCRIPT_PICK}"]`);
      const art = () => root.querySelector(`[data-layout="${SCRIPT_PICK}"] .hrf__art`);
      script = cursorScript(root, cursor, { delay: 0.6 });
      scriptRef.current = script;
      script.enter(card, -60, 140);
      script.scroll(() => scrollRef.current, card, 0.3, "x", 16);
      script
        .move(art, 0.35, 0.62, 0.6)
        .click(card, () => {
          setChoice(SCRIPT_PICK);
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
        // Paused mid-script: finish where it was going. Scrolled away mid-script: it starts over when the scene rests.
        if (!playingRef.current && !takenRef.current && !doneRef.current) {
          doneRef.current = true;
          setChoice(SCRIPT_PICK);
        }
      }
    };
  }, [active, playing, ready, mode, progress]);

  useEffect(() => {
    if (active && !playing && !takenRef.current && !doneRef.current) {
      doneRef.current = true;
      setChoice(SCRIPT_PICK);
    }
  }, [active, playing]);

  // The typed bar names the layout the result shows.
  useEffect(() => {
    say(`Layout: ${choiceOf(choice).label}, 9:16`);
  }, [say, choice]);

  const takeOver = useCallback(() => {
    if (takenRef.current) return;
    takenRef.current = true;
    setTaken(true);
    scriptRef.current?.kill();
    scriptRef.current = null;
    // Desktop: the scroll may have the pick part-way in. The result finishes changing at once and the drawn cursor
    // goes: from here the scene is the visitor's.
    if (cursorRef.current) gsap.set(cursorRef.current, { opacity: 0 });
    followRef.current?.();
  }, []);

  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key !== "Tab") takeOver();
  };

  const view = (
    <ReframeView
      mode={mode}
      choice={choiceOf(choice)}
      onChoice={(id) => {
        takeOver();
        setChoice(id);
      }}
      run={(active || live) && playing}
      alignRef={alignRef}
      heroVideo={heroVideo}
      wideRef={wideRef}
      scrollRef={scrollRef}
      scrollable={taken}
    />
  );

  if (mode === "tabs") {
    if (!active) return null;
    return (
      <div ref={rootRef} className="hrf" data-mode="tabs" data-wide="" data-state="in" onPointerDownCapture={takeOver} onKeyDownCapture={onKeyDownCapture}>
        {view}
        <StageCursor ref={cursorRef} />
      </div>
    );
  }

  if (!layer || !scene) return null;
  return createPortal(
    <div
      ref={rootRef}
      className="hrf"
      data-mode="scroll"
      data-live={live ? "" : undefined}
      style={boxStyle(layer)}
      onPointerDownCapture={takeOver}
      onKeyDownCapture={onKeyDownCapture}
    >
      {view}
      <StageCursor ref={cursorRef} />
    </div>,
    scene,
  );
}

/** Space above a group label, or above a row of cards, where the Layout panel's scroll stops (px under the header). */
const LABEL_INSET = 12;
/** A row stop keeps its group label (18 px line, 10 px gap) fully out of view above it. */
const ROW_INSET = 6;
/** The faded band at the scroller's foot (`--hrf-fade` in reframe.css): a target must end above it. */
const FADE_PX = 40;

/**
 * The Layout panel's scroll that shows `target` whole and stops on a clean boundary: a group label at the top if the
 * whole group fits, else a full row of cards with its label out of view, never half a row. The list gets just enough
 * room at its foot for that stop to be reachable. Null when there is nothing to scroll.
 */
function scrollStop(box: HTMLElement | null, target: Element | null): number | null {
  if (!box || !target) return null;
  const origin = box.getBoundingClientRect().top - box.scrollTop;
  const y = (el: Element) => el.getBoundingClientRect().top - origin;
  const need = target.getBoundingClientRect().bottom - origin - (box.clientHeight - FADE_PX);
  const last = y(target) - ROW_INSET;
  const stops = (selector: string, inset: number) =>
    Array.from(box.querySelectorAll(selector))
      .map((el) => Math.max(0, y(el) - inset))
      .filter((top) => top >= need - 0.5 && top <= last + 0.5);
  const labels = stops(".hrf__group", LABEL_INSET);
  const top = labels.length > 0 ? Math.min(...labels) : Math.min(...stops(".hrf__card", ROW_INSET), last);
  const short = top - (box.scrollHeight - box.clientHeight);
  if (short > 0) box.style.paddingBottom = `${Number.parseFloat(getComputedStyle(box).paddingBottom) + Math.ceil(short)}px`;
  return top;
}

/* ---------- The composed view: wide source with its frame, the vertical result, the Layout panel ---------- */

/**
 * What the scroll controls in the view. `blend(v)`: 1 shows the layout picked, 0 the arriving clip's own picture (the
 * left host, full frame), values between mix the two. `lead(which)`: keeps the shot and the best clip's video at the
 * same second, the named one keeping time (null: leave both alone). `hold(on)`: on, Auto stays on the left host (the
 * arriving clip's); off, it follows whoever talks again after a beat. `settle()`: ends a layout glide at once.
 */
type ViewHandle = { blend(value: number): void; lead(which: "clip" | "shot" | null): void; hold(on: boolean): void; settle(): void };

type ViewProps = {
  mode: "scroll" | "tabs";
  choice: LayoutChoice;
  onChoice(id: string): void;
  /** Videos may play. */
  run: boolean;
  /** The view sets it (see `ViewHandle`). */
  alignRef: React.RefObject<ViewHandle | null>;
  /** Scroll mode: the best clip's video on the wall (the same shot as the left host's crop). */
  heroVideo?: () => HTMLVideoElement | null;
  wideRef: React.RefObject<HTMLDivElement | null>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  scrollable: boolean;
};

function targetsFor(choice: LayoutChoice, host: Host, manual: boolean, prior: Record<LayerKey, Box>): Record<LayerKey, Box> {
  const layers = layersOf(choice);
  const source = layers.find((layer) => layer.kind === "source");
  const speakers = layers.filter((layer): layer is TemplateLayer => layer.kind === "speaker");
  const box = (layer: TemplateLayer, o = 1): Box => ({ x: layer.frame.x, y: layer.frame.y, w: layer.frame.width, h: layer.frame.height, o });
  const next: Record<LayerKey, Box> = {
    src: source ? box(source) : { ...prior.src, o: 0 },
    left: { ...prior.left, o: 0 },
    right: { ...prior.right, o: 0 },
    manual: { ...prior.manual, o: 0 },
  };
  const [first, second] = speakers;
  if (first && second) {
    next.left = box(first);
    next.right = box(second);
    next.manual = box(first, 0);
  } else if (first) {
    const other: Host = host === "left" ? "right" : "left";
    next[manual ? "manual" : host] = box(first);
    next[other] = box(first, 0);
    if (manual) next[host] = box(first, 0);
    else next.manual = box(first, 0);
  }
  return next;
}

/** The arriving clip's picture as layers: the left host over the whole result, nothing else. */
const ARRIVAL: Record<LayerKey, Box> = {
  src: { x: 0, y: 0, w: 1, h: 0.5, o: 0 },
  left: { x: 0, y: 0, w: 1, h: 1, o: 1 },
  right: { x: 0, y: 0, w: 1, h: 1, o: 0 },
  manual: { x: 0, y: 0, w: 1, h: 1, o: 0 },
};
const mixBox = (a: Box, b: Box, t: number): Box =>
  t >= 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t, o: a.o + (b.o - a.o) * t };
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

function ReframeView({ mode, choice, onChoice, run, alignRef, heroVideo, wideRef, scrollRef, scrollable }: ViewProps) {
  const heroVideoRef = useRef(heroVideo);
  heroVideoRef.current = heroVideo;
  const masterRef = useRef<HTMLVideoElement>(null);
  const cropRefs = useRef<Record<Host, HTMLVideoElement | null>>({ left: null, right: null });
  const cropBoxRefs = useRef<Record<Host, HTMLDivElement | null>>({ left: null, right: null });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const frameRefs = useRef<(HTMLDivElement | null)[]>([null, null]);
  const holeRefs = useRef<(SVGRectElement | null)[]>([null, null]);
  const [host, setHost] = useState<Host>("left");
  const [manual, setManual] = useState<number | null>(null);
  const hostRef = useRef<Host>("left");
  const manualRef = useRef<number | null>(null);
  const dragging = useRef(false);
  const boxes = useRef<Record<LayerKey, Box>>({
    src: { x: 0, y: 0, w: 1, h: 0.5, o: 0 },
    left: { x: 0, y: 0, w: 1, h: 1, o: 1 },
    right: { x: 0, y: 0, w: 1, h: 1, o: 0 },
    manual: { x: 0, y: 0, w: 1, h: 1, o: 0 },
  });
  const frames = useRef([
    { x: HOME_X.left, o: 1 },
    { x: HOME_X.right, o: 0 },
  ]);
  const twoUp = speakerCount(choice) === 2;
  const following = manual === null || twoUp;
  // Picking Auto (or Clip default, which resolves to it) hands the frame back to the speaker.
  const select = (id: string) => {
    if (choiceOf(id).layers.length === 0) setManual(null);
    onChoice(id);
  };

  // Layout or follow-state change: glide every layer to its new place.
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    const next = targetsFor(choice, hostRef.current, manual !== null && !twoUp, boxes.current);
    const instant = firstLayout.current;
    firstLayout.current = false;
    (Object.keys(next) as LayerKey[]).forEach((key) => {
      const box = boxes.current[key];
      gsap.killTweensOf(box);
      if (instant) Object.assign(box, next[key]);
      else gsap.to(box, { ...next[key], duration: 0.7, ease: EASE });
    });
    const [f0, f1] = frames.current;
    if (!f0 || !f1) return;
    gsap.killTweensOf(f0);
    gsap.killTweensOf(f1);
    if (twoUp) {
      gsap.to(f0, { x: HOME_X.left, o: 1, duration: 0.7, ease: EASE });
      gsap.to(f1, { x: HOME_X.right, o: 1, duration: 0.7, ease: EASE });
    } else {
      gsap.to(f1, { x: manual ?? HOME_X[hostRef.current], o: 0, duration: 0.5, ease: EASE });
      if (manual !== null) Object.assign(f0, { x: manual, o: 1 });
      else gsap.to(f0, { x: HOME_X[hostRef.current], o: 1, duration: 0.7, ease: EASE });
    }
  }, [choice, manual, twoUp]);

  // Speaker change while following one speaker: the result cuts, the frame glides.
  const lastHost = useRef(host);
  useLayoutEffect(() => {
    if (lastHost.current === host) return;
    lastHost.current = host;
    if (twoUp || manual !== null) return;
    const next = targetsFor(choice, host, false, boxes.current);
    for (const key of ["left", "right"] as const) {
      gsap.killTweensOf(boxes.current[key]);
      Object.assign(boxes.current[key], next[key]);
    }
    const f0 = frames.current[0];
    if (f0) {
      gsap.killTweensOf(f0);
      gsap.to(f0, { x: HOME_X[host], duration: 0.7, ease: EASE });
    }
  }, [host, choice, twoUp, manual]);

  manualRef.current = manual;

  // The clock: the wide shot is the master; the crops follow it; the canvas draws source and dragged-frame layers.
  useEffect(() => {
    const master = masterRef.current;
    const canvas = canvasRef.current;
    const result = resultRef.current;
    if (!master || !canvas || !result) return;
    const ctx = canvas.getContext("2d");
    let frame = 0;
    let lastSync = 0;
    const followers = () => [cropRefs.current.left, cropRefs.current.right].filter((v): v is HTMLVideoElement => Boolean(v));
    const sync = (force = false) => {
      for (const video of followers()) {
        if (force || Math.abs(video.currentTime - master.currentTime) > 0.08) {
          try {
            video.currentTime = master.currentTime;
          } catch {
            // Not seekable yet.
          }
        }
      }
    };
    /** 1: the layout picked; 0: the arriving clip's picture (set by the scroll, `ViewHandle.blend`). */
    let blend = 1;
    let leading: "clip" | "shot" | null = null;
    let lastLead = 0;
    let holding = false;
    let holdUntil = 0;
    const draw = (src: Box, man: Box, frameX: number) => {
      const w = canvas.width;
      const h = canvas.height;
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      if (master.readyState < 2) return;
      const mw = master.videoWidth;
      const mh = master.videoHeight;
      if (src.o > 0.01) {
        // Contain: the whole wide shot, letterboxed in its band.
        const bw = src.w * w;
        const bh = src.h * h;
        const scale = Math.min(bw / mw, bh / mh);
        const dw = mw * scale;
        const dh = mh * scale;
        ctx.globalAlpha = src.o;
        ctx.drawImage(master, src.x * w + (bw - dw) / 2, src.y * h + (bh - dh) / 2, dw, dh);
      }
      if (man.o > 0.01) {
        const x = frameX;
        const sw = FRAME_W * mw;
        const sh = FRAME_H * mh;
        const bw = man.w * w;
        const bh = man.h * h;
        // Cover the layer box with the frame's window, centred.
        const scale = Math.max(bw / sw, bh / sh);
        const cw = bw / scale;
        const ch = bh / scale;
        ctx.globalAlpha = man.o;
        ctx.drawImage(master, x * mw + (sw - cw) / 2, FRAME_TOP * mh + (sh - ch) * 0.35, cw, ch, man.x * w, man.y * h, bw, bh);
      }
      ctx.globalAlpha = 1;
    };
    const paint = () => {
      // Away from rest the layers move to the arriving clip's picture without any of them going see-through: the left
      // host's box grows to the whole result, and a box sharing the result with it (Stacked's lower half) closes
      // against the edge it lies on, so the two always meet exactly. Layers with no such place (a source band, a
      // dragged frame, the other host full-frame) fade instead.
      const shown = (key: LayerKey) => {
        const picked = boxes.current[key];
        if (blend >= 1) return picked;
        if (key === "right" && picked.o > 0.5 && picked.h < 0.99 && boxes.current.left.o > 0.5) {
          return mixBox({ x: picked.x, w: picked.w, y: picked.y + picked.h / 2 > 0.5 ? 1 : 0, h: 0, o: 1 }, picked, blend);
        }
        return mixBox(ARRIVAL[key], picked, blend);
      };
      for (const key of ["left", "right"] as const) {
        const el = cropBoxRefs.current[key];
        const box = shown(key);
        if (!el) continue;
        el.style.left = `${box.x * 100}%`;
        el.style.top = `${box.y * 100}%`;
        el.style.width = `${box.w * 100}%`;
        el.style.height = `${box.h * 100}%`;
        el.style.opacity = box.o.toFixed(3);
        el.style.zIndex = box.o > 0.5 ? "2" : "1";
      }
      // The frames on the wide source follow the same blend: the left host's frame alone away from rest.
      const arrival = [
        { x: HOME_X.left, o: 1 },
        { x: HOME_X.right, o: 0 },
      ];
      let frameX = 0;
      frames.current.forEach((f, i) => {
        const from = arrival[i] ?? f;
        const x = blend >= 1 ? f.x : from.x + (f.x - from.x) * blend;
        const o = blend >= 1 ? f.o : from.o + (f.o - from.o) * blend;
        if (i === 0) frameX = x;
        const el = frameRefs.current[i];
        const hole = holeRefs.current[i];
        if (el) {
          el.style.left = `${x * 100}%`;
          el.style.opacity = o.toFixed(3);
        }
        if (hole) {
          hole.setAttribute("x", (x * 100).toFixed(3));
          hole.setAttribute("fill-opacity", o.toFixed(3));
        }
      });
      draw(shown("src"), shown("manual"), frameX);
    };
    const setRate = (rate: number) => {
      for (const video of [master, ...followers()]) if (video.playbackRate !== rate) video.playbackRate = rate;
    };
    /**
     * Keeps the shot and the best clip's video (the left host's crop of the same shot) at the same second while one
     * hands over to the other: a large gap is closed with one seek, a small one by playing the follower a little faster
     * or slower, so by the time the two pictures overlap they are the same frame.
     */
    const keepTime = (now: number) => {
      const clip = heroVideoRef.current?.() ?? null;
      if (!leading || !clip) return;
      const shot = cropRefs.current.left ?? master;
      // A paused follower is put on the leader's frame at a slower beat (each seek decodes a frame); a playing one is
      // nudged often.
      const waiting = leading === "clip" ? master.paused : clip.paused;
      if (now - lastLead < (waiting ? 350 : 60)) return;
      lastLead = now;
      if (shot.readyState < 2 || clip.readyState < 2) return;
      const length = master.duration || 20;
      // Seconds the follower is behind (negative: ahead), the short way round the loop.
      const behind = (ahead: number, back: number) => {
        let d = (ahead - back) % length;
        if (d > length / 2) d -= length;
        if (d < -length / 2) d += length;
        return d;
      };
      const nudge = (d: number) => (Math.abs(d) < 0.012 ? 1 : 1 + clamp(d * 4, -0.5, 0.5));
      try {
        if (leading === "clip") {
          const d = behind(clip.currentTime, shot.currentTime);
          if (clip.playbackRate !== 1) clip.playbackRate = 1;
          if (master.paused) {
            setRate(1);
            if (Math.abs(d) > 0.05) {
              master.currentTime = clip.currentTime % length;
              sync(true);
            }
          } else if (Math.abs(d) > 0.3) {
            setRate(1);
            master.currentTime = (clip.currentTime + 0.1) % length;
            sync(true);
          } else setRate(nudge(d));
        } else {
          const d = behind(shot.currentTime, clip.currentTime);
          setRate(1);
          if (clip.paused || Math.abs(d) > 0.3) {
            if (clip.playbackRate !== 1) clip.playbackRate = 1;
            if (Math.abs(d) > 0.04) clip.currentTime = (shot.currentTime + (clip.paused ? 0 : 0.1)) % (clip.duration || length);
          } else clip.playbackRate = nudge(d);
        }
      } catch {
        // Not seekable yet.
      }
    };
    alignRef.current = {
      blend(value) {
        blend = value;
      },
      lead(which) {
        if (which === leading) return;
        leading = which;
        lastLead = 0;
        if (which) return;
        setRate(1);
        const clip = heroVideoRef.current?.() ?? null;
        if (clip && clip.playbackRate !== 1) clip.playbackRate = 1;
      },
      hold(on) {
        if (on) holding = true;
        else if (holding) {
          holding = false;
          holdUntil = performance.now() + ARRIVE_HOLD_MS;
        }
      },
      settle() {
        for (const target of [...Object.values(boxes.current), ...frames.current]) for (const tween of gsap.getTweensOf(target)) tween.progress(1);
      },
    };
    const tick = (now: number) => {
      const seconds = master.currentTime;
      const speaking = holding || now < holdUntil ? "left" : speakerAt(seconds);
      if (speaking !== hostRef.current) {
        hostRef.current = speaking;
        setHost(speaking);
      }
      if (now - lastSync > 300) {
        lastSync = now;
        sync();
      }
      keepTime(now);
      paint();
      frame = requestAnimationFrame(tick);
    };
    const size = new ResizeObserver(() => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(result.clientWidth * ratio);
      canvas.height = Math.round(result.clientHeight * ratio);
      paint();
    });
    size.observe(result);
    const onSeek = () => sync(true);
    master.addEventListener("seeked", onSeek);
    master.addEventListener("playing", onSeek);
    master.addEventListener("loadeddata", paint);
    frame = requestAnimationFrame(tick);
    return () => {
      alignRef.current?.lead(null);
      alignRef.current = null;
      cancelAnimationFrame(frame);
      size.disconnect();
      master.removeEventListener("seeked", onSeek);
      master.removeEventListener("playing", onSeek);
      master.removeEventListener("loadeddata", paint);
    };
  }, [alignRef]);

  // Play and pause all three together.
  useEffect(() => {
    const videos = [masterRef.current, cropRefs.current.left, cropRefs.current.right].filter((v): v is HTMLVideoElement => Boolean(v));
    for (const video of videos) {
      if (run) video.play().catch(() => {});
      else video.pause();
    }
  }, [run]);

  // Dragging the frame (pointer) and nudging it (arrow keys).
  const wideX = (clientX: number) => {
    const box = wideRef.current?.getBoundingClientRect();
    if (!box) return null;
    return clampX((clientX - box.left) / box.width - FRAME_W / 2);
  };
  const place = (x: number) => {
    const f0 = frames.current[0];
    if (f0) {
      gsap.killTweensOf(f0);
      Object.assign(f0, { x, o: 1 });
    }
    setManual(x);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (twoUp) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragging.current = true;
    const x = wideX(event.clientX);
    if (x !== null) place(x);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const x = wideX(event.clientX);
    if (x !== null) place(x);
  };
  const onPointerUp = () => {
    dragging.current = false;
  };
  const onFrameKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.08 : 0.02;
    const from = manualRef.current ?? frames.current[0]?.x ?? HOME_X.left;
    const keys: Record<string, number> = { ArrowLeft: from - step, ArrowRight: from + step, Home: 0, End: 1 - FRAME_W };
    const next = keys[event.key];
    if (next === undefined) return;
    event.preventDefault();
    place(clampX(next));
  };

  const frameValue = Math.round(((manual ?? HOME_X[host]) / (1 - FRAME_W)) * 100);

  return (
    <>
      <div
        ref={wideRef}
        className="hrf__wide"
        data-two={twoUp ? "" : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <video ref={masterRef} className="hrf__video" src={WIDE.video} poster={WIDE.poster} muted loop playsInline preload="auto" />
        <div className="hrf__marks">
        <svg className="hrf__dim" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <mask id={`hrf-mask-${mode}`}>
              <rect x="0" y="0" width="100" height="100" fill="white" />
              {[0, 1].map((i) => (
                <rect
                  key={i}
                  ref={(node) => {
                    holeRefs.current[i] = node;
                  }}
                  x={(frames.current[i]?.x ?? 0) * 100}
                  y={FRAME_TOP * 100}
                  width={FRAME_W * 100}
                  height={FRAME_H * 100}
                  fill="black"
                  fillOpacity={frames.current[i]?.o ?? 0}
                />
              ))}
            </mask>
          </defs>
          <rect x="0" y="0" width="100" height="100" fill="rgba(0,0,0,0.5)" mask={`url(#hrf-mask-${mode})`} />
        </svg>
        {[0, 1].map((i) => {
          const control = i === 0 && !twoUp;
          return (
            <div
              key={i}
              ref={(node) => {
                frameRefs.current[i] = node;
              }}
              className="hrf__frame"
              data-control={control ? "" : undefined}
              style={{ top: `${FRAME_TOP * 100}%`, width: `${FRAME_W * 100}%`, height: `${FRAME_H * 100}%` }}
              {...(control
                ? {
                    role: "slider",
                    tabIndex: 0,
                    "aria-label": "9:16 frame position",
                    "aria-valuemin": 0,
                    "aria-valuemax": 100,
                    "aria-valuenow": frameValue,
                    "aria-valuetext": `${following ? `Following the ${host} speaker` : "Placed by hand"}, ${frameValue}%`,
                    onKeyDown: onFrameKey,
                  }
                : { "aria-hidden": true })}
            />
          );
        })}
        </div>
      </div>
      <div ref={resultRef} className="hrf__result" role="img" aria-label={`Vertical result, ${choice.label} layout`}>
        <canvas ref={canvasRef} className="hrf__canvas" />
        {(["left", "right"] as const).map((key) => (
          <div
            key={key}
            ref={(node) => {
              cropBoxRefs.current[key] = node;
            }}
            className="hrf__crop"
          >
            <video
              ref={(node) => {
                cropRefs.current[key] = node;
              }}
              className="hrf__video"
              src={CROPS[key].video}
              poster={CROPS[key].poster}
              muted
              loop
              playsInline
              preload="auto"
            />
          </div>
        ))}
      </div>
      <div className="hrf__panel">
        {mode === "scroll" ? (
          <div className="hrf__head">
            <span className="hrf__title">Layout</span>
            <svg className="hrf__close" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </div>
        ) : null}
        <div ref={scrollRef} className="hrf__scroll" data-lenis-prevent={scrollable ? "" : undefined}>
          <div className="hrf__top">
            <span className="hrf__heading">Scene layout</span>
            {mode === "scroll" ? <ApplyAll /> : null}
          </div>
          <div className="hrf__groups">
            {LAYOUT_GROUPS.map((group) => (
              <section key={group} className="hrf__group" aria-label={group}>
                <p className="hrf__label">{group}</p>
                <div className="hrf__grid">
                  {LAYOUTS.filter((entry) => entry.group === group).map((entry) => (
                    <LayoutCard key={entry.id} choice={entry} active={entry.id === choice.id} onSelect={select} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

/** The panel's "Apply to all scenes" checkbox (here it only toggles). */
function ApplyAll() {
  const [checked, setChecked] = useState(false);
  return (
    <label className="hrf__apply">
      <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
      <span className="hrf__box" aria-hidden="true">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      </span>
      Apply to all scenes
    </label>
  );
}

/** One layout tile, as `framing-preset-thumbnails.tsx` draws it: the template's glyph art and its label. */
function LayoutCard({ choice, active, onSelect }: { choice: LayoutChoice; active: boolean; onSelect(id: string): void }) {
  const label = choice.id === "clip-default" ? "Use clip default layout" : `Use ${choice.label} layout`;
  return (
    <button type="button" className="hrf__card" data-layout={choice.id} aria-pressed={active} aria-label={label} onClick={() => onSelect(choice.id)}>
      <span className="hrf__art" aria-hidden="true">
        {choice.layers.length === 0 ? (
          <>
            <SpeakerGlyph />
            <span className="hrf__dash" data-auto={choice.id === "auto" ? "" : undefined} />
          </>
        ) : (
          choice.layers.map((layer, index) => (
            <span
              key={index}
              className="hrf__glyph-layer"
              data-kind={layer.kind}
              style={{ left: `${layer.frame.x * 100}%`, top: `${layer.frame.y * 100}%`, width: `${layer.frame.width * 100}%`, height: `${layer.frame.height * 100}%` }}
            >
              {layer.kind === "speaker" ? <SpeakerGlyph /> : <SourceGlyph fit={layer.fit} />}
            </span>
          ))
        )}
      </span>
      <span className="hrf__name">{choice.label}</span>
      {active ? (
        <span className="hrf__check" aria-hidden="true">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        </span>
      ) : null}
    </button>
  );
}

function SpeakerGlyph() {
  return (
    <span className="hrf__speaker">
      <span className="hrf__head-dot" />
      <span className="hrf__body" />
    </span>
  );
}

function SourceGlyph({ fit }: { fit: "cover" | "contain" }) {
  return (
    <span className="hrf__source">
      <span className="hrf__screen" data-fit={fit}>
        <span className="hrf__line" />
        <span className="hrf__line hrf__line--short" />
      </span>
    </span>
  );
}
