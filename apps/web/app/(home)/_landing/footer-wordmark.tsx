"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { usePageMotion } from "./demo/page-motion";
import { useReducedMotion } from "./demo/hooks";
import { LOCKUP, maskUrl } from "./footer-shapes";
import { Grain, MeshGradient } from "./mesh-gradient";

/**
 * Narriflow's gradient colours. The first is the base and the later ones are layered over it, each a little
 * rarer: pink, amber, blue, deep navy (the roles of the reference's coral, amber, blue and navy).
 */
export const BRAND_GRADIENT = ["#E5527E", "#F2A33A", "#7C9BFF", "#0B1E4A"] as const;

const LOCKUP_MASK = maskUrl(LOCKUP.width, LOCKUP.height, LOCKUP.mark, LOCKUP.word);

type Spring = { value: number; velocity: number; target: number; stiffness: number; damping: number; mass: number };

const spring = (stiffness: number, damping: number, mass: number): Spring => ({
  value: 0,
  velocity: 0,
  target: 0,
  stiffness,
  damping,
  mass,
});

/** Advances a spring by `dt` seconds in small steps; returns whether it is still moving. */
function advance(s: Spring, dt: number): boolean {
  const steps = Math.ceil(dt / (1 / 240));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const force = -s.stiffness * (s.value - s.target) - s.damping * s.velocity;
    s.velocity += (force / s.mass) * h;
    s.value += s.velocity * h;
  }
  const moving = Math.abs(s.value - s.target) > 0.05 || Math.abs(s.velocity) > 0.05;
  if (!moving) {
    s.value = s.target;
    s.velocity = 0;
  }
  return moving;
}

/**
 * The giant grey lockup behind the footer card. It rises once from behind the
 * card (0.6 s) when 30% of the footer is in view. Under a mouse or pen, a soft
 * circle follows the pointer on springs and shows a moving colour field
 * through the lockup's own shape; the field is created on the first visit and
 * freezes while the circle shrinks away. Touch, reduced motion: grey only.
 */
export function FooterWordmark() {
  const riseRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const spotRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  const [lit, setLit] = useState(false);
  const [inside, setInside] = useState(false);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  // One-time rise from behind the card. Armed only with motion on, so nothing hides without JavaScript.
  useEffect(() => {
    const rise = riseRef.current;
    const footer = rise?.closest("footer");
    if (!rise || !footer || reduced || paused || rise.dataset.risen !== undefined) return;
    const box = footer.getBoundingClientRect();
    const visible = Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0);
    if (visible >= Math.min(box.height, window.innerHeight) * 0.3) return;
    rise.dataset.armed = "";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        rise.dataset.risen = "";
        observer.disconnect();
      },
      { threshold: 0.3 },
    );
    observer.observe(footer);
    return () => {
      observer.disconnect();
      // Leaving early (pause, reduced motion) shows the lockup in place.
      if (rise.dataset.risen === undefined) delete rise.dataset.armed;
    };
  }, [reduced, paused]);

  // The spotlight: position and radius on springs, written to CSS variables (no React render per frame).
  useEffect(() => {
    const box = boxRef.current;
    const spot = spotRef.current;
    if (!box || !spot) return;
    const x = spring(280, 32, 0.55);
    const y = spring(280, 32, 0.55);
    const r = spring(160, 24, 0.8);
    let frame = 0;
    let last = 0;

    const paint = () => {
      spot.style.setProperty("--x", `${x.value.toFixed(1)}px`);
      spot.style.setProperty("--y", `${y.value.toFixed(1)}px`);
      spot.style.setProperty("--r", `${Math.max(0, r.value).toFixed(1)}px`);
    };
    const tick = (now: number) => {
      const dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60;
      last = now;
      const moving = [advance(x, dt), advance(y, dt), advance(r, dt)].some(Boolean);
      paint();
      frame = moving ? requestAnimationFrame(tick) : 0;
      if (!moving) last = 0;
    };
    const run = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const aim = (event: PointerEvent, entering: boolean) => {
      const rect = box.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      x.target = px;
      y.target = py;
      // A fresh circle grows where the pointer is instead of flying in from its last spot.
      if (entering && r.value < 1) {
        x.value = px;
        y.value = py;
      }
      r.target = Math.min(180, Math.max(90, rect.width * 0.15));
      run();
    };
    const enter = (event: PointerEvent) => {
      if (event.pointerType === "touch" || reducedRef.current) return;
      setLit(true);
      setInside(true);
      aim(event, true);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch" || reducedRef.current) return;
      setInside(true);
      aim(event, false);
    };
    const leave = () => {
      setInside(false);
      r.target = 0;
      run();
    };

    box.addEventListener("pointerenter", enter);
    box.addEventListener("pointermove", move, { passive: true });
    box.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("pointerenter", enter);
      box.removeEventListener("pointermove", move);
      box.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <div className="lp-foot__mark" aria-hidden="true">
      <div ref={riseRef} className="lp-foot__rise">
        <div
          ref={boxRef}
          className="lp-foot__box"
          style={{ "--lp-lockup-mask": LOCKUP_MASK } as CSSProperties}
        >
          <svg className="lp-foot__lockup" viewBox={`0 0 ${LOCKUP.width} ${LOCKUP.height}`} focusable="false" aria-hidden="true">
            <path d={LOCKUP.mark} />
            <path d={LOCKUP.word} />
          </svg>
          <div className="lp-foot__glow">
            <div ref={spotRef} className="lp-foot__spot">
              {lit ? <MeshGradient colors={BRAND_GRADIENT} playing={inside && !paused} density={2} /> : null}
              {lit ? <Grain /> : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
