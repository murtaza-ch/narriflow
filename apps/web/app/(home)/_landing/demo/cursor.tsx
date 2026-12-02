"use client";

import "./demo.css";

/**
 * The scripted arrow cursor. Render it once inside the demo root and spread
 * `demo.cursor` on it; `ctx.cursor.moveTo` / `click` position it from
 * the target's rect relative to the root (imperatively, no re-render). It is
 * hidden on touch devices, under reduced motion and after takeover.
 */
export function DemoCursor({
  ref,
  hidden,
}: {
  ref: (node: HTMLDivElement | null) => void;
  hidden: boolean;
}) {
  return (
    <div ref={ref} className="lp-cursor" data-hidden={hidden ? "" : undefined} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="lp-cursor__arrow" aria-hidden="true">
        <path d="M5.2 2.8 19.4 13.9c.6.5.3 1.4-.5 1.4h-6.1l3.3 6.1c.3.5.1 1.1-.4 1.4l-1.7.9c-.5.3-1.1.1-1.4-.4l-3.4-6.2-3.6 4.4c-.5.6-1.4.3-1.4-.5V3.6c0-.8.9-1.3 1.6-.8Z" />
      </svg>
    </div>
  );
}
