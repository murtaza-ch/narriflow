"use client";

import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { PageMotionProvider, usePageMotion } from "./demo/page-motion";
import { LinkUrlProvider } from "./link-field";
import { landingSerif } from "./serif";
import "./tokens.css";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Landing v6 page root (`.lp`). Provides the page pause control's state
 * (`usePageMotion`) and the one link-field URL shared by the hero and
 * closing fields (`useLinkUrl`).
 *
 * Sets `data-motion` on the root: `"on"`, `"paused"` (Pause animations is on)
 * or `"reduced"` (prefers-reduced-motion). CSS loops carry `lp-loop` and only
 * run while it is `"on"`. Runs the one IntersectionObserver that adds `.is-in`
 * to `[data-reveal]` elements as they enter view; content is fully visible
 * without JavaScript and reveals only arm once `data-motion` is `"on"`.
 *
 * `captionLineY` is `CAPTION_POSITION_Y_DEFAULTS.bottom` (percent of frame
 * height) from the server; it becomes `--lp-caption-y`, which `LiveCaption`
 * positions against. Native scrolling only.
 */
export function Shell({ captionLineY, children }: { captionLineY: number; children: ReactNode }) {
  return (
    <PageMotionProvider>
      <LinkUrlProvider>
        <ShellRoot captionLineY={captionLineY}>{children}</ShellRoot>
      </LinkUrlProvider>
    </PageMotionProvider>
  );
}

function ShellRoot({ captionLineY, children }: { captionLineY: number; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { paused } = usePageMotion();
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const media = window.matchMedia(REDUCE_QUERY);
    const sync = () => {
      root.dataset.motion = media.matches ? "reduced" : pausedRef.current ? "paused" : "on";
    };

    // Reveal what is already on screen before arming, so it never hides.
    const fold = window.innerHeight;
    for (const node of root.querySelectorAll<HTMLElement>("[data-reveal]")) {
      if (node.getBoundingClientRect().top < fold) node.classList.add("is-in");
    }
    sync();
    media.addEventListener("change", sync);

    const reveals = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add("is-in");
          reveals.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    const watch = (scope: ParentNode) => {
      for (const node of scope.querySelectorAll("[data-reveal]:not(.is-in)")) reveals.observe(node);
    };
    watch(root);
    // Sections that mount reveal targets later (client-only parts) are picked up too.
    const added = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches("[data-reveal]:not(.is-in)")) reveals.observe(node);
          watch(node);
        }
      }
    });
    added.observe(root, { childList: true, subtree: true });

    return () => {
      media.removeEventListener("change", sync);
      added.disconnect();
      reveals.disconnect();
      delete root.dataset.motion;
    };
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || root.dataset.motion === "reduced") return;
    // Pausing shows anything still waiting to reveal; it never hides again.
    if (paused) for (const node of root.querySelectorAll("[data-reveal]")) node.classList.add("is-in");
    root.dataset.motion = paused ? "paused" : "on";
  }, [paused]);

  return (
    <div ref={rootRef} className={`lp ${landingSerif.variable}`} style={{ "--lp-caption-y": `${captionLineY}%` } as CSSProperties}>
      {children}
    </div>
  );
}
