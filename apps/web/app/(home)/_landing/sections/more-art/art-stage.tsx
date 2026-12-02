"use client";

import { type ReactNode, useRef } from "react";
import { useInView } from "../../demo/hooks";

/**
 * The upper part of an extra card: its scene, faded out at the bottom. `data-live` is set while a third of it is in
 * view; the scene's loop runs only then, and only while the page's motion is on (`more-art.css`). Out of view,
 * paused or under reduced motion the scene shows its finished state.
 */
export function ArtStage({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const live = useInView(ref, "0px", { amount: 0.35 });
  return (
    <div ref={ref} className="xa__stage" data-live={live ? "" : undefined} aria-hidden="true">
      <div className="xa-scene">{children}</div>
    </div>
  );
}
