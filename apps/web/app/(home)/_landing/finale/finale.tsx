"use client";

import { type CSSProperties, Fragment, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import gsap from "gsap";
import Link from "next/link";
import { useUser } from "@clerk/nextjs";
import { useReducedMotion } from "../demo/hooks";
import { usePageMotion } from "../demo/page-motion";
import { FooterDots } from "../footer-dots";
import { maskUrl, WAVE } from "../footer-shapes";
import { BRAND_GRADIENT } from "../footer-wordmark";
import { Grain, MeshGradient } from "../mesh-gradient";
import { ROUTES, signUpHref } from "../routes";
import { Ribbon, type RibbonHandle } from "./ribbon";
import "./finale.css";

/*
 * The hidden ending, after melius.com's (`melius-footer-spec.md`, parts C and
 * D). The page first ends after the footer card. Keeping on scrolling down at
 * the bottom (240 px of wheel input, or a third of that on touch), tabbing
 * past the last footer link, or pressing End or Page Down there opens one
 * extra screen, once per visit: the page glides down to it, a wide waveform
 * of colour (the mark's bars repeated) collapses to a point while a coin
 * rises through it, then "Start for free" and its button appear over a ribbon
 * of caption cards that streams in from the left and starts drifting.
 * Reduced motion or a paused page: the screen opens already formed.
 */

const PINK = "#E5527E";
const WAVE_MASK = maskUrl(WAVE.width, WAVE.height, WAVE.path);
/** Wheel input (px) past the bottom that opens the ending; touch movement counts 2.5 times. */
const THRESHOLD = 240;

/** Linear between the progress table's breakpoints: Q = 0, 1 and 1.16. */
function along(q: number, at0: number, at1: number, atEnd: number): number {
  if (q <= 1) return at0 + (at1 - at0) * Math.max(0, q);
  return at1 + (atEnd - at1) * Math.min(1, (q - 1) / 0.16);
}

export function Finale() {
  const rootRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const shapeRef = useRef<HTMLDivElement>(null);
  const coinRef = useRef<HTMLImageElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const arrowRef = useRef<HTMLSpanElement>(null);
  const ribbonRef = useRef<RibbonHandle>(null);
  const speedRef = useRef(1);
  const timelineRef = useRef<gsap.core.Timeline | null>(null);
  const { isSignedIn } = useUser();
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  const motionRef = useRef({ reduced, paused });
  motionRef.current = { reduced, paused };

  const [near, setNear] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [flowing, setFlowing] = useState(false);
  const [shown, setShown] = useState(false);

  const label = isSignedIn ? "Open workspace" : "Start for free";
  const words = label.split(" ");

  // Mount the ribbon (and fetch its images) once the visitor is near the bottom.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setNear(true);
        watch.disconnect();
      },
      { rootMargin: "0px 0px 800px 0px" },
    );
    watch.observe(root);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let opened = false;
    let wheel = 0;
    let touchY: number | null = null;
    let addedLock = false;

    const atBottom = () =>
      window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
    const block = (event: Event) => {
      if (event.cancelable) event.preventDefault();
    };
    const chars = () => [...root.querySelectorAll<HTMLElement>(".lp-fin__char")];

    /** Shape and coin for progress `q` (the reference's progress table). */
    const applyQ = (q: number) => {
      const group = groupRef.current;
      const shape = shapeRef.current;
      const coin = coinRef.current;
      const frame = frameRef.current;
      if (!group || !shape || !frame) return;
      const H = frame.clientHeight;
      const mobile = frame.clientWidth < 768;
      group.style.transform = `scale(${along(q, 1, 0.75, 0.7)})`;
      shape.style.transform = `translate(-50%, -50%) scale(${along(q, 1, 1, 0)}, ${along(q, 1, 1, 0.1)})`;
      if (coin) {
        const lift = mobile ? along(q, 0, -0.55, -0.65) : along(q, 0, -0.7, -0.8);
        coin.style.transform = `translateY(${(lift * H).toFixed(1)}px) scale(${along(q, 1, 0.5, 0.32)}, ${along(q, 1, 0.35, 0.16)})`;
      }
      speedRef.current = 1 + 11 * Math.min(1, Math.max(0, q));
    };

    /** The finished screen: heading, button and ribbon in place. */
    const form = () => {
      setCollapsed(true);
      setShown(true);
      setFlowing(true);
      const layer = layerRef.current;
      if (layer) gsap.set(layer, { opacity: 1, y: 0, scale: 1, pointerEvents: "auto" });
      gsap.set(chars(), { scale: 1, color: "#ffffff" });
      if (arrowRef.current) gsap.set(arrowRef.current, { scale: 1, opacity: 1 });
      gsap.set(ribbonRef.current?.reveals() ?? [], { scale: 1, opacity: 1 });
    };

    const sequence = (from: number) => {
      const layer = layerRef.current;
      if (!layer) return;
      const progress = { q: from };
      const timeline = gsap.timeline({
        onComplete: () => {
          timelineRef.current = null;
          // Reached by Tab: the link already has focus, so give it the focus sweep the entrance held back.
          if (linkRef.current?.matches(":focus-visible")) {
            gsap.to(chars(), { color: PINK, duration: 0.35, ease: "power2.out", stagger: 0.015, overwrite: "auto" });
          }
        },
      });
      timelineRef.current = timeline;
      timeline.to(progress, { q: 1.16, duration: 1.2, ease: "sine.inOut", onUpdate: () => applyQ(progress.q) }, 0);
      timeline.call(() => setCollapsed(true), [], 1.2);
      timeline.set(layer, { pointerEvents: "auto" }, 1.18);
      timeline.fromTo(
        layer,
        { opacity: 0, y: window.innerHeight * 0.1, scale: 0.5 },
        { opacity: 1, y: 0, scale: 1, duration: 0.35, ease: "power2.out" },
        1.18,
      );
      timeline.fromTo(
        chars(),
        { scale: 0.85, color: PINK },
        { scale: 1, color: "#ffffff", duration: 0.55, ease: "power2.out", stagger: 0.02 },
        1.22,
      );
      if (arrowRef.current) {
        timeline.fromTo(arrowRef.current, { scale: 0.8, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.25, ease: "power2.out" }, 1.22);
      }
      const cards = ribbonRef.current?.reveals() ?? [];
      timeline.fromTo(cards, { scale: 0.85, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.5, ease: "power2.out", stagger: 0.05 }, 1.32);
      timeline.call(() => setFlowing(true), [], 3.2);
      timeline.call(() => setShown(true), [], 1.32 + 0.05 * Math.max(0, cards.length - 1) + 0.5);
    };

    const release = () => {
      window.removeEventListener("wheel", block);
      window.removeEventListener("touchmove", block);
      if (addedLock) document.body.removeAttribute("data-scroll-lock");
    };

    const open = () => {
      if (opened) return;
      opened = true;
      detach();
      // Hold the page still while it glides; the attribute also stops Lenis (hero/features-section.tsx).
      window.addEventListener("wheel", block, { passive: false });
      window.addEventListener("touchmove", block, { passive: false });
      if (!document.body.hasAttribute("data-scroll-lock")) {
        document.body.setAttribute("data-scroll-lock", "");
        addedLock = true;
      }
      // Open the section on the DOM first so the new page bottom can be measured right away; React catches up.
      root.dataset.revealed = "";
      flushSync(() => setRevealed(true));
      const start = window.scrollY;
      const target = document.documentElement.scrollHeight - window.innerHeight;
      const { reduced: still, paused: held } = motionRef.current;
      if (still || held) {
        window.scrollTo({ top: target, behavior: "instant" });
        form();
        release();
        return;
      }
      const duration = Math.min(1.2, Math.max(0.95, 0.85 + (0.3 * (target - start)) / window.innerHeight));
      const glide = { y: start };
      let q = 0;
      let started = false;
      gsap.to(glide, {
        y: target,
        duration,
        ease: "sine.inOut",
        onUpdate(this: gsap.core.Tween) {
          window.scrollTo({ top: glide.y, behavior: "instant" });
          if (started) return;
          const eased = this.ratio;
          q = Math.max(q, 0.1 * eased);
          applyQ(q);
          // The collapse starts before arriving, so there is no dead pause at the bottom.
          if (eased >= 0.78) {
            started = true;
            sequence(q);
          }
        },
        onComplete: release,
      });
    };

    const onWheel = (event: WheelEvent) => {
      if (event.deltaY <= 0 || !atBottom()) wheel = 0;
      else wheel += event.deltaY;
      if (wheel >= THRESHOLD) open();
    };
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y === undefined) return;
      const up = touchY === null ? 0 : touchY - y;
      touchY = y;
      if (up <= 0 || !atBottom()) wheel = 0;
      else wheel += up * 2.5;
      if (wheel >= THRESHOLD) open();
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.key === "End" || event.key === "PageDown") && atBottom()) open();
    };
    // Tabbing past the last footer link lands on the (still hidden) call to action, which opens the ending.
    const onFocus = () => open();

    const detach = () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("keydown", onKey);
      root.removeEventListener("focusin", onFocus);
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("keydown", onKey);
    root.addEventListener("focusin", onFocus);
    return () => {
      detach();
      release();
      timelineRef.current?.kill();
    };
  }, []);

  // Pausing the page mid-ending finishes it at once.
  useEffect(() => {
    if (paused) timelineRef.current?.progress(1);
  }, [paused]);

  // Hover or focus sweeps the heading to pink, left to right; leaving sweeps it back.
  useEffect(() => {
    const link = linkRef.current;
    if (!link) return;
    const sweep = (color: string) => () => {
      if (!link.closest(".lp-fin[data-revealed]") || timelineRef.current) return;
      const still = motionRef.current.reduced;
      gsap.to(link.querySelectorAll(".lp-fin__char"), {
        color,
        duration: still ? 0 : 0.35,
        ease: "power2.out",
        stagger: still ? 0 : 0.015,
        overwrite: "auto",
      });
    };
    const on = sweep(PINK);
    const off = sweep("#ffffff");
    link.addEventListener("pointerenter", on);
    link.addEventListener("pointerleave", off);
    link.addEventListener("focus", on);
    link.addEventListener("blur", off);
    return () => {
      link.removeEventListener("pointerenter", on);
      link.removeEventListener("pointerleave", off);
      link.removeEventListener("focus", on);
      link.removeEventListener("blur", off);
    };
  }, []);

  return (
    <section ref={rootRef} className="lp-fin" data-revealed={revealed ? "" : undefined} aria-label="Start for free">
      <FooterDots className="lp-fin__body">
        <div ref={frameRef} className="lp-fin__frame" />
        {revealed && !collapsed ? (
          <div ref={groupRef} className="lp-fin__group" aria-hidden="true">
            <div ref={shapeRef} className="lp-fin__shape" style={{ "--lp-wave-mask": WAVE_MASK } as CSSProperties}>
              <MeshGradient colors={BRAND_GRADIENT} playing={!paused && !reduced} speed={speedRef} />
              <Grain />
            </div>
            <div className="lp-fin__track">
              <img ref={coinRef} className="lp-fin__coin" src="/landing/v6/finale/coin.webp" alt="" draggable={false} />
            </div>
          </div>
        ) : null}
        <div ref={layerRef} className="lp-fin__layer">
          {near || revealed ? <Ribbon ref={ribbonRef} frameRef={frameRef} flowing={flowing && !reduced} paused={paused} shown={shown} /> : null}
          <div className="lp-fin__cta">
            <Link ref={linkRef} href={isSignedIn ? ROUTES.workspace : signUpHref()} scroll={false} className="lp-fin__link">
              <span className="lp-sr">{label}</span>
              <span className="lp-fin__heading" aria-hidden="true">
                {words.map((word, w) => (
                  <Fragment key={w}>
                    {w > 0 ? " " : null}
                    <span className="lp-fin__word">
                      {[...word].map((char, c) => (
                        <span key={c} className="lp-fin__char">
                          {char}
                        </span>
                      ))}
                    </span>
                  </Fragment>
                ))}
              </span>
              <span ref={arrowRef} className="lp-fin__arrow" aria-hidden="true">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" />
                </svg>
              </span>
            </Link>
          </div>
        </div>
      </FooterDots>
    </section>
  );
}
