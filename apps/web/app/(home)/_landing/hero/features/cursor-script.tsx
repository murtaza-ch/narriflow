"use client";

import { forwardRef } from "react";
import { EASE, gsap } from "../motion";

/** The drawn cursor (same art as the Clips feature's). Position it with a `CursorScript`. */
export const StageCursor = forwardRef<HTMLSpanElement>(function StageCursor(_, ref) {
  return (
    <span ref={ref} className="hc-cursor" aria-hidden="true">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5.2 2.8 19.4 13.9c.6.5.3 1.4-.5 1.4h-6.1l3.3 6.1c.3.5.1 1.1-.4 1.4l-1.7.9c-.5.3-1.1.1-1.4-.4l-3.4-6.2-3.6 4.4c-.5.6-1.4.3-1.4-.5V3.6c0-.8.9-1.3 1.6-.8Z" />
      </svg>
    </span>
  );
});

type Target = () => Element | null;

/**
 * A scripted cursor on one GSAP timeline. Targets are looked up when the step runs (a panel may have scrolled since the
 * script was written). `click` follows the brief: arrive, pause 120 ms, press 80 ms (`data-pressed` on the target), then
 * `onPress` makes the UI respond. `kill()` stops everything and hides the cursor.
 */
export function cursorScript(root: HTMLElement, cursor: HTMLElement, options: { delay?: number } = {}) {
  const tl = gsap.timeline({ delay: options.delay ?? 0 });
  const spawned: gsap.core.Tween[] = [];
  const at = (el: Element | null, fx = 0.5, fy = 0.55) => {
    const base = root.getBoundingClientRect();
    const box = el?.getBoundingClientRect();
    return box ? { x: box.left - base.left + box.width * fx, y: box.top - base.top + box.height * fy } : { x: base.width / 2, y: base.height / 2 };
  };
  const spawn = (tween: gsap.core.Tween) => {
    spawned.push(tween);
  };
  const api = {
    timeline: tl,
    /** Shows the cursor near `target`, offset by (dx, dy) px, and glides it in. */
    enter(target: Target, dx = 90, dy = 120) {
      tl.call(() => {
        const point = at(target());
        gsap.set(cursor, { x: point.x + dx, y: point.y + dy, opacity: 0 });
        spawn(gsap.to(cursor, { opacity: 1, duration: 0.2 }));
      });
      return api;
    },
    move(target: Target, duration = 0.7, fx?: number, fy?: number) {
      tl.call(() => spawn(gsap.to(cursor, { ...at(target(), fx, fy), duration, ease: EASE })));
      tl.to({}, { duration });
      return api;
    },
    click(target: Target, onPress: () => void) {
      let pressed: Element | null = null;
      tl.to({}, { duration: 0.12 });
      tl.call(() => {
        pressed = target();
        pressed?.setAttribute("data-pressed", "");
      });
      tl.to({}, { duration: 0.08 });
      tl.call(() => {
        pressed?.removeAttribute("data-pressed");
        onPress();
      });
      return api;
    },
    /** Scrolls `scroller` (vertically or, with `axis: "x"`, horizontally) so `target` sits `inset` px from its start. */
    scroll(scroller: () => HTMLElement | null, target: Target, duration = 0.7, axis: "x" | "y" = "y", inset = 16) {
      tl.call(() => {
        const box = scroller();
        const el = target();
        if (!box || !el) return;
        const outer = box.getBoundingClientRect();
        const inner = el.getBoundingClientRect();
        if (axis === "y") {
          const top = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + inner.top - outer.top - inset));
          spawn(gsap.to(box, { scrollTop: top, duration, ease: EASE }));
        } else {
          const left = Math.max(0, Math.min(box.scrollWidth - box.clientWidth, box.scrollLeft + inner.left - outer.left - inset));
          spawn(gsap.to(box, { scrollLeft: left, duration, ease: EASE }));
        }
      });
      tl.to({}, { duration });
      return api;
    },
    wait(seconds: number) {
      tl.to({}, { duration: seconds });
      return api;
    },
    call(fn: () => void) {
      tl.call(fn);
      return api;
    },
    hide(after = 0.6) {
      tl.to(cursor, { opacity: 0, duration: 0.3 }, `+=${after}`);
      return api;
    },
    kill() {
      tl.kill();
      for (const tween of spawned) tween.kill();
      root.querySelectorAll("[data-pressed]").forEach((el) => {
        el.removeAttribute("data-pressed");
      });
      gsap.killTweensOf(cursor);
      gsap.set(cursor, { opacity: 0 });
    },
  };
  return api;
}

export type CursorScript = ReturnType<typeof cursorScript>;
