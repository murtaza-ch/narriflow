"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Lenis from "lenis";
import "lenis/dist/lenis.css";
import { usePageMotion } from "../demo/page-motion";
import { CLIPS_ROW } from "./features/clips";
import { HERO_CLIPS } from "./hero-data";
import { driveDeck } from "./features/slot-pose";
import { createSignal, DEMO_FROM, DEMO_TO, DEMO_TO_LAST, fadeTo, gsap, ramp, STEP_FROM, STEP_TO } from "./motion";
import {
  FEATURES,
  FeatureBlocks,
  type FeaturePhase,
  FeaturesHeader,
  ScenePanels,
  type StageFacts,
  StepBlocks,
  StepInfo,
  TypedBar,
} from "./stage";
import { Wall, type WallController } from "./wall";
import "./wall.css";
import "./features.css";

type Mode = "scroll" | "tabs";

const WIDE = "(min-width: 900px)";
const REDUCE = "(prefers-reduced-motion: reduce)";

/** The first step engages once this much of the frame's height has come up into the viewport. */
const ENGAGE_SHOWN = 0.6;
/** The cut plays once this much of the wall's row has come up into the viewport. */
const CUT_ROW_SHOWN = 0.5;
/** The cut plays only while the visitor is still near the columns' start (screens past their top). */
const CUT_LATEST = 0.3;
/** A move of more than this many screens between two scroll updates is a jump (restored scroll, anchor), not a scroll. */
const JUMP_SCREENS = 0.5;

/**
 * The Features section (PAGE-V4 section 3). Desktop (900 px and wider): the header, then three columns. The left
 * column's five step blocks scroll; the centre (frame and typed bar) and the right (copy) are
 * `position: sticky` for the whole run, so as the section arrives everything is already in place.
 *
 * The scroll drives the scenes. The layout gives one number, the scene position `x` (0 Find … 4 Publish): each step
 * after the first adds 0 to 1 as its heading's top travels from `STEP_FROM` to `STEP_TO` of the viewport's height, so
 * `x` is whole while a scene rests (about half a screen of scroll) and moves between two scenes over the other half.
 * The hand-off between scenes (the clip's flight, the panels' fades, the copy's cross-fade) is a function of `x`
 * (`driveDeck` for the clips, the `at` signal each scene reads for its panels), so it follows the scroll in both
 * directions and stops when the scroll stops. The current step is `x` rounded. While a scene rests, its demo follows
 * the scroll too (`demo`: 0 to 1 across the rest), so nothing in the frame changes without the scroll except footage and
 * caption playback and the bar's typing. Once per visit, when the visitor
 * scrolls down to it, the frame first shows the long source video and cuts it into the five clips (`wall.tsx`).
 * Lenis smooth scrolling for the whole page is created here (desktop with motion). Under 900 px each step is a block
 * of its own.
 */
export function Features({ facts }: { facts: StageFacts }) {
  const sectionRef = useRef<HTMLElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const pinRef = useRef<HTMLDivElement>(null);
  const wallBoxRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const lenisRef = useRef<Lenis | null>(null);

  const { paused } = usePageMotion();
  const [mode, setMode] = useState<Mode | null>(null);
  const [reduced, setReduced] = useState(false);
  const [wall, setWall] = useState<WallController | null>(null);
  /** The wall stands as the Find the clips row (the cut has landed, or was skipped). */
  const [formed, setFormed] = useState(false);
  const [active, setActive] = useState(0);
  const [engaged, setEngaged] = useState(false);
  const [progress] = useState(() => FEATURES.map(() => createSignal(0)));
  /** The scene position `x`: 0 Find … 4 Publish, fractions while the scroll is between two scenes. */
  const [at] = useState(() => createSignal(0));
  /** Each scene's demo progress, 0 to 1: it follows the scroll while the scene rests (`DEMO_FROM` in motion.ts). */
  const [demo] = useState(() => FEATURES.map(() => createSignal(0)));
  const [phases, setPhases] = useState<FeaturePhase[]>(() => FEATURES.map(() => "before"));
  const [visible, setVisible] = useState<boolean[]>(() => FEATURES.map(() => false));
  /** What each scene asks the typed bar to say (its selected style, layout or post); null for the step's action. */
  const [said, setSaid] = useState<readonly (string | null)[]>(() => FEATURES.map(() => null));
  const say = useCallback((index: number, text: string | null) => {
    setSaid((prior) => (prior[index] === text ? prior : prior.map((value, i) => (i === index ? text : value))));
  }, []);
  const blockEls = useRef<(HTMLElement | null)[]>(FEATURES.map(() => null));
  const titleEls = useRef<(HTMLElement | null)[]>(FEATURES.map(() => null));
  const activeRef = useRef(0);
  const wallRef = useRef<WallController | null>(null);
  wallRef.current = wall;
  const formedRef = useRef(false);
  formedRef.current = formed;
  const engagedRef = useRef(false);
  /** The visitor followed a link into the section: it skips the cut. */
  const linkedRef = useRef(false);
  /** Reads the layout and sets the current step and the cut (set by the scroll effect). */
  const syncRef = useRef<() => void>(() => {});

  const playing = !paused && !reduced;

  useLayoutEffect(() => {
    const wide = window.matchMedia(WIDE);
    const reduce = window.matchMedia(REDUCE);
    const sync = () => {
      setReduced(reduce.matches);
      setMode(wide.matches ? "scroll" : "tabs");
    };
    sync();
    wide.addEventListener("change", sync);
    reduce.addEventListener("change", sync);
    return () => {
      wide.removeEventListener("change", sync);
      reduce.removeEventListener("change", sync);
    };
  }, []);

  // Lenis drives the page scroll on desktop with motion; paused while a dialog holds the body scroll lock.
  useEffect(() => {
    if (mode !== "scroll" || reduced) return;
    const lenis = new Lenis({
      lerp: 0.1,
      prevent: (node) => Boolean(node.closest?.("[role='dialog'], [data-lenis-prevent]")),
    });
    lenisRef.current = lenis;
    const tick = (time: number) => lenis.raf(time * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);
    const syncLock = () => {
      if (document.body.hasAttribute("data-scroll-lock")) lenis.stop();
      else lenis.start();
    };
    const lock = new MutationObserver(syncLock);
    lock.observe(document.body, { attributes: true, attributeFilter: ["data-scroll-lock"] });
    syncLock();
    return () => {
      lock.disconnect();
      gsap.ticker.remove(tick);
      gsap.ticker.lagSmoothing(500, 33);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, [mode, reduced]);

  // Reduced motion on desktop: the scenes' hand-offs are GSAP tweens; they complete at once, so a step changes without
  // movement (only this section and the hidden ending use GSAP, and the ending opens already formed then).
  useEffect(() => {
    if (mode !== "scroll" || !reduced) return;
    const previous = gsap.globalTimeline.timeScale();
    gsap.globalTimeline.timeScale(1000);
    return () => {
      gsap.globalTimeline.timeScale(previous);
    };
  }, [mode, reduced]);

  const select = useCallback((index: number, engage: boolean) => {
    if (activeRef.current !== index) {
      activeRef.current = index;
      setActive(index);
    }
    if (engagedRef.current !== engage) {
      engagedRef.current = engage;
      setEngaged(engage);
    }
  }, []);

  // The wall's place: scaled so its row of five lies exactly on the Find the clips row in the frame. Measured from the
  // layout alone (never from a scroll event), before the first paint and again whenever the pin or the frame resizes.
  useLayoutEffect(() => {
    if (mode !== "scroll") return;
    const pin = pinRef.current;
    const wallBox = wallBoxRef.current;
    const frameBox = frameRef.current;
    if (!pin || !wallBox || !frameBox) return;
    const place = () => {
      const pinBox = pin.getBoundingClientRect();
      const f = frameBox.getBoundingClientRect();
      const hw = wallBox.querySelector<HTMLElement>(".hw");
      if (!hw || f.width === 0) return;
      const width = CLIPS_ROW.w * f.width;
      const s = width / Math.max(1, hw.offsetWidth);
      const height = hw.offsetHeight * s;
      const cx = f.left - pinBox.left + CLIPS_ROW.x * f.width + width / 2;
      const cy = f.top - pinBox.top + CLIPS_ROW.y * f.width + height / 2;
      gsap.set(wallBox, { x: cx - (wallBox.offsetLeft + wallBox.offsetWidth / 2), y: cy - (wallBox.offsetTop + wallBox.offsetHeight / 2), scale: s });
      // Text inside the scaled wall is counter-scaled by this, so it reads at its real size; it sizes on the frame.
      pin.style.setProperty("--hs-inv", Math.max(1, 1 / s).toFixed(4));
      pin.style.setProperty("--hs-fw", `${f.width.toFixed(1)}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pin);
    observer.observe(frameBox);
    document.fonts?.ready.then(place);
    return () => {
      observer.disconnect();
      gsap.set(wallBox, { clearProps: "transform" });
      pin.style.removeProperty("--hs-inv");
      pin.style.removeProperty("--hs-fw");
    };
  }, [mode]);

  // Desktop: the layout gives the scene position and cues the cut, on every scroll and once at mount (no scroll needed).
  useEffect(() => {
    if (mode !== "scroll") return;
    const cols = colsRef.current;
    const frame = frameRef.current;
    const pin = pinRef.current;
    if (!cols || !frame || !pin) return;
    /** The cut has been played or skipped. */
    let cued = false;
    /** The last position (screens past the columns' top) seen while the wall's row was still below the fold. */
    let below: number | null = null;

    /** Find's own text (the page title over the row, each clip's score and card text) and the glow, looked up lazily. */
    let findText: HTMLElement[] = [];
    let board: HTMLElement | null = null;
    let glow: HTMLElement | null = null;
    const infos = Array.from(cols.querySelectorAll<HTMLElement>(".hs-info"));
    let shownX = Number.NaN;
    /** What the section itself fades with the scene position: the copy, Find's text, the glow. */
    const stage = (x: number) => {
      if (x === shownX && board && findText.length > 0) return;
      shownX = x;
      infos.forEach((info, i) => {
        // Gone by 0.4 of a change, so two paragraphs are never readable at once; it drops 12 px as it goes.
        const d = Math.min(1, Math.abs(x - i) * 2.5);
        fadeTo(info, 1 - d);
        info.style.transform = `translateY(calc(-50% + ${(12 * d).toFixed(2)}px))`;
      });
      board ??= pin.querySelector<HTMLElement>(".hcb.hk-scene");
      if (findText.length === 0) findText = Array.from(pin.querySelectorAll<HTMLElement>(".hw__card, .hw__score"));
      glow ??= pin.querySelector<HTMLElement>(".hw__glow");
      // Find's text is gone before the clips start to move (`FLIGHT[0]` starts at 0.06); at rest it is the
      // stylesheet's again (its entrance after the cut is there).
      const text = x <= 0 ? "" : (1 - ramp(x, 0, 0.05)).toFixed(3);
      for (const el of findText) if (el.style.opacity !== text) el.style.opacity = text;
      if (board && board.style.opacity !== text) board.style.opacity = text;
      fadeTo(glow, 0.1 * ramp(x, 0, 1));
      // Out of sight, the scores stop painting (a blurred badge can otherwise leave its number on a moving clip).
      if (x > 0.06) pin.setAttribute("data-away", "");
      else pin.removeAttribute("data-away");
    };

    const sync = () => {
      const vh = window.innerHeight;
      const colsTop = cols.getBoundingClientRect().top;
      // Screens the columns' top has passed the viewport's top: negative while the section arrives.
      const rel = -colsTop / vh;

      // The scene position: each later step adds 0 to 1 as its heading comes up (the ranges never overlap, the
      // headings are a screen apart). Reduced motion changes scene without movement.
      const tops = titleEls.current.map((title) => (title ? title.getBoundingClientRect().top / vh : Number.POSITIVE_INFINITY));
      let x = 0;
      tops.forEach((top, i) => {
        if (i > 0) x += ramp(top, STEP_FROM, STEP_TO);
      });
      if (reduced) x = Math.round(x);
      const index = Math.round(x);

      const wallNow = wallRef.current;
      if (!cued && wallNow) {
        const row = wallNow.root.getBoundingClientRect();
        if (row.top + row.height * CUT_ROW_SHOWN > vh) below = rel;
        else {
          cued = true;
          // Scrolled into it from above: the cut. Landed in the middle (anchor, restored scroll, a jump): the wall.
          const scrolled = below !== null && rel - below < JUMP_SCREENS && rel < CUT_LATEST && !linkedRef.current;
          if (scrolled) wallNow.playIntro();
          else wallNow.finishIntro();
        }
      }
      // Moving on toward the next step mid-cut finishes it.
      if (x > 0) wallNow?.finishIntro();
      progress.forEach((signal, i) => {
        signal.set(i <= index ? 1 : 0);
      });
      // Engaged once most of the frame is in view and the wall has formed; it lets go only once the frame is fully
      // below the viewport again (leaving at the bottom, the last scene stays as it is).
      const f = frame.getBoundingClientRect();
      const engage = formedRef.current && (engagedRef.current ? f.top < vh : f.top + f.height * ENGAGE_SHOWN <= vh);
      select(index, engage);
      // The scenes follow at once, whatever the scroll is doing: the section's own text, the five clips, then each
      // scene's listener. Only the wall still forming (the cut) holds the stage on Find.
      const shown = formedRef.current ? x : 0;
      stage(shown);
      if (wallNow && formedRef.current) driveDeck(wallNow, shown);
      // Each scene's demo follows the scroll through its rest. Reduced motion or a paused page: the finished demo.
      demo.forEach((signal, i) => {
        const last = i === demo.length - 1;
        if (!formedRef.current) signal.set(0);
        else if (reduced || !playing) signal.set(i <= index ? 1 : 0);
        else signal.set(ramp(tops[i] ?? Number.POSITIVE_INFINITY, DEMO_FROM, last ? DEMO_TO_LAST : DEMO_TO));
      });
      at.set(shown);
    };
    syncRef.current = sync;
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      syncRef.current = () => {};
      progress.forEach((signal) => {
        signal.set(0);
      });
      const wallNow = wallRef.current;
      if (wallNow) driveDeck(wallNow, 0);
      at.set(0);
      for (const signal of demo) signal.set(0);
      stage(0);
    };
  }, [mode, reduced, playing, progress, at, demo, select]);

  // The wall mounting or forming changes what the layout means: read it again without waiting for a scroll.
  useEffect(() => {
    if (wall || formed) syncRef.current();
  }, [wall, formed]);

  // Find's text makes its entrance once, as the wall forms (`data-forming`, read by features.css and clips.css). Later
  // it only follows the scroll.
  useEffect(() => {
    const pin = pinRef.current;
    if (!formed || !pin) return;
    pin.setAttribute("data-forming", "");
    const timer = window.setTimeout(() => pin.removeAttribute("data-forming"), 900);
    return () => {
      window.clearTimeout(timer);
      pin.removeAttribute("data-forming");
    };
  }, [formed]);

  // Blocks mode: a block's scene mounts (turns active) once it comes within a screen of the viewport and stays, so the
  // page never reflows under the visitor; its progress is 1 while it is in view, which starts its script and its bar.
  useEffect(() => {
    if (mode !== "tabs") return;
    const near = FEATURES.map(() => false);
    const shown = FEATURES.map(() => false);
    const sync = () => {
      const next = FEATURES.map((_, i): FeaturePhase => (near[i] ? "active" : "before"));
      setPhases((prior) => (prior.every((value, i) => value === next[i]) ? prior : next));
      setVisible((prior) => (prior.every((value, i) => value === shown[i]) ? prior : [...shown]));
      progress.forEach((signal, i) => {
        signal.set(shown[i] ? 1 : 0);
      });
    };
    const watch = (flags: boolean[], sticky: boolean, rootMargin: string) =>
      new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const index = blockEls.current.indexOf(entry.target as HTMLElement);
            if (index >= 0) flags[index] = sticky ? flags[index] || entry.isIntersecting : entry.isIntersecting;
          }
          sync();
        },
        { rootMargin },
      );
    const nearObserver = watch(near, true, "100% 0px 100% 0px");
    const viewObserver = watch(shown, false, "-18% 0px -18% 0px");
    for (const el of blockEls.current) {
      if (!el) continue;
      nearObserver.observe(el);
      viewObserver.observe(el);
    }
    sync();
    return () => {
      nearObserver.disconnect();
      viewObserver.disconnect();
      progress.forEach((signal) => {
        signal.set(0);
      });
    };
  }, [mode, progress]);

  const scrollToY = useCallback(
    (y: number) => {
      if (lenisRef.current) lenisRef.current.scrollTo(y, { duration: 1.2 });
      else window.scrollTo({ top: y, behavior: reduced ? "auto" : "smooth" });
    },
    [reduced],
  );

  /** Scrolls to step `index`: its block's top at the viewport's top, where its heading sits past the middle. */
  const onSelect = useCallback(
    (index: number) => {
      const block = blockEls.current[index];
      if (!block) return;
      const y = block.getBoundingClientRect().top + window.scrollY;
      // Arriving by a link: the finished wall, no cut on the way.
      if (!formedRef.current) linkedRef.current = true;
      scrollToY(y);
    },
    [scrollToY],
  );

  // Nav and footer links: `#features` scrolls to the section, `#clips` … `#publish` to their steps. Blocks mode leaves
  // them to the browser (each block carries its id).
  useEffect(() => {
    if (mode !== "scroll") return;
    const onClick = (event: MouseEvent) => {
      const href = (event.target as Element | null)?.closest?.("a[href^='#']")?.getAttribute("href") ?? "";
      const index = FEATURES.findIndex((feature) => `#${feature.id}` === href);
      if (href === "#features") {
        const section = sectionRef.current;
        if (!section) return;
        event.preventDefault();
        if (!formedRef.current) linkedRef.current = true;
        const margin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
        scrollToY(section.getBoundingClientRect().top + window.scrollY - margin);
      } else if (index >= 0) {
        event.preventDefault();
        onSelect(index);
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [mode, onSelect, scrollToY]);

  // A page opened at `/#clips` … `/#publish`: the steps render after hydration, so the browser found no target; go
  // there once, without the cut.
  useEffect(() => {
    if (mode !== "scroll") return;
    const index = FEATURES.findIndex((feature) => `#${feature.id}` === window.location.hash);
    const block = blockEls.current[index];
    if (!block) return;
    linkedRef.current = true;
    window.scrollTo({ top: block.getBoundingClientRect().top + window.scrollY, behavior: "instant" });
  }, [mode]);

  const blockRef = useCallback((index: number, node: HTMLElement | null) => {
    blockEls.current[index] = node;
  }, []);
  const titleRef = useCallback((index: number, node: HTMLElement | null) => {
    titleEls.current[index] = node;
  }, []);

  const onSettled = useCallback(() => setFormed(true), []);

  const current = FEATURES[active] ?? FEATURES[0];

  return (
    <section ref={sectionRef} id="features" className="hs" data-mode={mode ?? undefined} aria-labelledby="features-title">
      {mode === "scroll" ? (
        <>
          <div className="hs-top">
            <FeaturesHeader id="features-title" />
          </div>
          <div ref={colsRef} className="hs-cols">
            <div className="hs-col hs-col--steps">
              <StepBlocks facts={facts} onSelect={onSelect} blockRef={blockRef} titleRef={titleRef} />
            </div>
            <div className="hs-col hs-col--stage">
              <div ref={pinRef} className="hs__pin" data-formed={formed ? "" : undefined} data-feature={engaged ? current?.id : undefined}>
                <div className="hs-stage">
                  <div className="hs-stage__col">
                    {/* biome-ignore lint/a11y/useSemanticElements: a named live-demo region, not a form fieldset */}
                    <div
                      ref={frameRef}
                      className="hs-frame lk-frame"
                      data-tone="indigo"
                      role="group"
                      aria-label={`${current?.heading ?? "Feature"} Live demo`}
                    >
                      <div className="lk-frame__inner hs-frame__inner" />
                    </div>
                    <TypedBar step={active} text={said[active]} live={engaged} instant={!playing} />
                  </div>
                </div>
                <div ref={wallBoxRef} className="hs__wall">
                  <Wall clips={HERO_CLIPS} playing={playing} onController={setWall} onSettled={onSettled} />
                </div>
                <ScenePanels wall={wall} active={active} engaged={engaged} progress={progress} at={at} demo={demo} motion={!reduced} playing={playing} say={say} />
              </div>
            </div>
            <div className="hs-col hs-col--info">
              <StepInfo facts={facts} />
            </div>
          </div>
        </>
      ) : null}
      {mode === "tabs" ? (
        <div className="hs-sec">
          <FeaturesHeader id="features-title" />
          <FeatureBlocks
            facts={facts}
            phases={phases}
            progress={progress}
            visible={visible}
            motion={!reduced}
            playing={playing}
            said={said}
            say={say}
            blockRef={blockRef}
          />
        </div>
      ) : null}
    </section>
  );
}
