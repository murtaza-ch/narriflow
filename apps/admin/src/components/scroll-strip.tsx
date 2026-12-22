import { Box, type BoxProps } from "@chakra-ui/react";
import { useLayoutEffect } from "react";
import { useScrollEdges } from "./table/use-scroll-edges";

const SELECTED = "[aria-current=page], [data-state=checked]";
const FADE = "32px";

/**
 * One row of choices that scrolls sideways when it does not fit. The selected
 * one is always brought into view, and a cut edge fades. Its one child is the row.
 */
export function ScrollStrip({ current, ...rest }: BoxProps & { /** Changes with the selection. */ current: unknown }) {
  const [ref, edges, strip] = useScrollEdges();

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection is what moves it
  useLayoutEffect(() => {
    if (!strip) return;
    const reveal = () => {
      const selected = strip.querySelector(SELECTED)?.getBoundingClientRect();
      const view = strip.getBoundingClientRect();
      if (!selected || (selected.left >= view.left && selected.right <= view.right)) return;
      // Not `scrollIntoView`: that would move the page as well.
      strip.scrollLeft += selected.left + selected.width / 2 - (view.left + view.width / 2);
    };
    reveal();
    // Fonts and counts that arrive later widen the row.
    const observer = new ResizeObserver(reveal);
    if (strip.firstElementChild) observer.observe(strip.firstElementChild);
    return () => observer.disconnect();
  }, [strip, current]);

  return (
    <Box
      ref={ref}
      minW="0"
      overflowX="auto"
      overflowY="hidden"
      css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
      maskImage={
        edges.overflowing
          ? `linear-gradient(to right, transparent, black ${edges.start ? FADE : "0px"}, black calc(100% - ${edges.end ? FADE : "0px"}), transparent)`
          : undefined
      }
      {...rest}
    />
  );
}
