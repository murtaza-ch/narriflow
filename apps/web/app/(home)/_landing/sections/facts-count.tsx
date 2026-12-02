"use client";

import { useEffect, useRef } from "react";
import { usePageMotion } from "../demo/page-motion";
import { useReducedMotion } from "../demo/hooks";

const COUNT_MS = 1100;
const ease = (t: number) => 1 - (1 - t) ** 4;

/**
 * A figure that counts up from zero the first time it enters view. The server
 * HTML and paused or reduced motion show the final value.
 */
export function CountUp({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const { paused } = usePageMotion();
  const reduced = useReducedMotion();
  const still = paused || reduced;
  const stillRef = useRef(still);
  stillRef.current = still;
  const done = useRef(false);

  useEffect(() => {
    const node = ref.current;
    if (!node || done.current) return;
    let frame = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        observer.disconnect();
        done.current = true;
        if (stillRef.current) return;
        const start = performance.now();
        const step = (now: number) => {
          const t = Math.min(1, (now - start) / COUNT_MS);
          node.textContent = String(Math.round(value * ease(t)));
          if (t < 1) frame = requestAnimationFrame(step);
        };
        node.textContent = "0";
        frame = requestAnimationFrame(step);
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      node.textContent = String(value);
    };
  }, [value]);

  return (
    <span ref={ref} className="lx-count">
      {value}
    </span>
  );
}
