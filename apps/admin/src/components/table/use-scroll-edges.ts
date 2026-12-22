import { useLayoutEffect, useState } from "react";

export interface ScrollEdges {
  /** The content is wider than its box. */
  overflowing: boolean;
  /** Something is scrolled out of view on the left, or on the right. */
  start: boolean;
  end: boolean;
}

const NONE: ScrollEdges = { overflowing: false, start: false, end: false };

/**
 * Watches a horizontal scroll box. A table that fits is left without a scroll
 * box of its own, so its header can stick to the page; this says when that is.
 */
export function useScrollEdges(): [(node: HTMLDivElement | null) => void, ScrollEdges, HTMLDivElement | null] {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState(NONE);

  useLayoutEffect(() => {
    if (!box) return;
    const content = box.firstElementChild as HTMLElement | null;
    const measure = () => {
      const width = content?.offsetWidth ?? 0;
      const overflowing = width > box.clientWidth + 1;
      const next = {
        overflowing,
        start: overflowing && box.scrollLeft > 0,
        end: overflowing && box.scrollLeft + box.clientWidth < width - 1,
      };
      setEdges((previous) =>
        previous.overflowing === next.overflowing && previous.start === next.start && previous.end === next.end
          ? previous
          : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    if (content) observer.observe(content);
    box.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      box.removeEventListener("scroll", measure);
    };
  }, [box]);

  return [setBox, edges, box];
}
