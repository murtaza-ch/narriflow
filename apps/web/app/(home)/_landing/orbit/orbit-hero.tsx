"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import { LinkField } from "../link-field";
import { ROUTES, signUpHref } from "../routes";
import { DotGlow } from "./dot-glow";
import { landingSerif } from "../serif";
import { type RingLayout, solveLayout, type TextRange } from "./geometry";
import { OrbitHeadline } from "./headline";
import { ORBIT_CARDS } from "./orbit-data";
import { Ring } from "./ring";
import "./orbit.css";

/** Measures `el` (or the text inside it) relative to the text block's centre, undoing the block's current scale. */
function rangeOf(el: Element | null, block: DOMRect, scale: number, text = false): TextRange | null {
  if (!el) return null;
  let box: DOMRect;
  if (text) {
    const range = document.createRange();
    range.selectNodeContents(el);
    box = range.getBoundingClientRect();
  } else box = el.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return null;
  const cx = block.left + block.width / 2;
  const cy = block.top + block.height / 2;
  return {
    dx: (box.left + box.width / 2 - cx) / scale,
    dy: (box.top + box.height / 2 - cy) / scale,
    w: box.width / scale,
    h: box.height / scale,
  };
}

/**
 * The hero (melius.com's, for Narriflow): a centred headline whose word swaps through a pixel mosaic, the link field
 * under it, and a slow ring of long videos and the clips cut from them, fitted around the text on every resize.
 */
export function OrbitHero() {
  const heroRef = useRef<HTMLElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  const { isSignedIn } = useUser();
  const [layout, setLayout] = useState<RingLayout | null>(null);
  const [inView, setInView] = useState(true);
  const appliedScale = useRef<number | null>(null);

  const solve = useCallback(() => {
    const hero = heroRef.current;
    const text = textRef.current;
    if (!hero || !text) return;
    const width = hero.clientWidth;
    const height = hero.clientHeight;
    if (!width || !height) return;
    const phone = width <= 699;
    const scale = appliedScale.current ?? (phone ? 0.8 : 1);
    const block = text.getBoundingClientRect();
    const ranges = [
      rangeOf(text.querySelector(".o-head__layout"), block, scale),
      rangeOf(text.querySelector(".o-sub"), block, scale, true),
      rangeOf(text.querySelector(".lp-field__form"), block, scale),
    ].filter((range): range is TextRange => range !== null);
    const nav = document.querySelector(".lp-nav__bar");
    const navBottom = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 72;
    const next = solveLayout({ width, height, navBottom, ranges, cardCount: { desktop: ORBIT_CARDS.length, phone: 10 } });
    appliedScale.current = next.textScale;
    hero.style.setProperty("--o-ox", `${next.ox}px`);
    hero.style.setProperty("--o-oy", `${next.oy}px`);
    text.style.setProperty("--o-ts", String(next.textScale));
    text.style.setProperty("--o-shift", `${next.textShift}px`);
    setLayout((prior) =>
      prior &&
      prior.width === next.width &&
      prior.height === next.height &&
      prior.base === next.base &&
      prior.radiusFront === next.radiusFront &&
      prior.radiusBack === next.radiusBack &&
      prior.textScale === next.textScale &&
      prior.textShift === next.textShift &&
      prior.rects.every((rect, i) => {
        const other = next.rects[i];
        return other && Math.abs(other.x - rect.x) < 0.5 && Math.abs(other.y - rect.y) < 0.5 && Math.abs(other.w - rect.w) < 0.5;
      })
        ? prior
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    solve();
    const hero = heroRef.current;
    if (!hero) return;
    let frame = 0;
    // Width changes re-solve; a phone's toolbar changing the height only (100svh is fixed) needs nothing.
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(solve);
    });
    resize.observe(hero);
    void document.fonts.ready.then(solve);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [solve]);

  useEffect(() => {
    const hero = heroRef.current;
    if (!hero) return;
    const observer = new IntersectionObserver((entries) => setInView(entries[0]?.isIntersecting ?? true));
    observer.observe(hero);
    return () => observer.disconnect();
  }, []);

  const sourceHref = isSignedIn ? ROUTES.upload : signUpHref(ROUTES.upload);

  return (
    <section
      ref={heroRef}
      id="hero"
      className="o-hero"
      aria-labelledby="hero-title"
      data-solved={layout ? "" : undefined}
    >
      <div className="o-dots" aria-hidden="true">
        <DotGlow hostRef={heroRef} enabled={!reduced && !paused} />
      </div>
      <div ref={textRef} className="o-text">
        <OrbitHeadline running={inView && !paused} reduced={reduced} fontFamily={landingSerif.style.fontFamily} onLayout={solve} />
        <p className="o-sub">
          Paste a link. Narriflow finds the good parts,
          <br />
          frames the speaker and writes the captions.
        </p>
        <LinkField size="compact" placeholder="Paste a YouTube link" className="o-field" />
      </div>
      {/* After the text in the page order, so Tab reaches the headline's field first; it paints underneath. */}
      <Ring cards={ORBIT_CARDS} layout={layout} reduced={reduced} paused={paused} sourceHref={sourceHref} />
    </section>
  );
}
