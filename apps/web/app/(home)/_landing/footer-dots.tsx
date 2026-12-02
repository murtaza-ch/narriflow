"use client";

import { type ReactNode, useRef } from "react";
import { usePageMotion } from "./demo/page-motion";
import { useReducedMotion } from "./demo/hooks";
import { DotGlow } from "./orbit/dot-glow";

/**
 * A block on the page's dot grid (15 px tiles, 2 px dots at 0.08 white). A
 * mouse lights the dots near it (`DotGlow`, shared with the hero), except with
 * reduced motion or while the page is paused.
 */
export function FooterDots({ className, children }: { className?: string; children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const { paused } = usePageMotion();
  return (
    <div ref={hostRef} className={className ? `lp-dots ${className}` : "lp-dots"}>
      <div className="lp-dots__glow" aria-hidden="true">
        <DotGlow hostRef={hostRef} enabled={!reduced && !paused} />
      </div>
      {children}
    </div>
  );
}
