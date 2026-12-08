"use client";

import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Box, chakra, Flex, Text } from "@chakra-ui/react";
import { Ban } from "lucide-react";
import type { AnimationType, PricingTier } from "@narriflow/validators";
import { ANIMATION_LABELS } from "../animation-commands";
import { TRANSITION_LABELS, type TransitionChoice } from "../transition-commands";
import { isAnimationEffect, TILE_REST_SEC, type TileEffect, tileFrameAt, tileTimeAt } from "../transition-tile-preview";
import { acquireTileRenderer, type TileRenderer } from "../transition-tile-renderer";
import { StudioLockGem } from "../studio-lock-gem";
import { SelectedCheck, tileProps } from "./panel-ui";

/**
 * One tile of the effect grid: a live demo of the plan's own effect over two neutral stills (the clip's frames are
 * behind a seek queue, not cheap to reach), drawn by the Studio's own WebGL effect pass in the page's one shared tile
 * context (`transition-tile-renderer.ts`) and copied into the tile's canvas. At rest it is one draw at p = 0.30; it plays
 * at display cadence while pointed at or focused. No React state follows the demo's clock.
 */

const FILL = { position: "absolute", inset: 0 } as const;
/** Still A in CSS, under the canvas: what a tile shows where the page has no WebGL2. */
const STILL_FALLBACK =
  "radial-gradient(circle at 50% 38%, rgba(255,255,255,0.55) 0 14%, transparent 15%), linear-gradient(160deg, #4a5d8a, #1d2742)";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);
}

/** A tile is a Transition (or None), or an Animation: the same demo over one still, with no cut. */
export type TileChoice = TransitionChoice | AnimationType;

export function TransitionTile<Choice extends TileChoice>({
  choice,
  selected,
  lockTier,
  onPick,
  ratio = "1 / 1",
}: {
  choice: Choice;
  /** Omitted on a tile that acts instead of choosing (a custom animation): no check, and no pressed state. */
  selected?: boolean;
  /** The plan that unlocks the tile, when the current plan lacks transitions: the tile shows a gold gem. */
  lockTier: PricingTier | null;
  onPick: (choice: Choice) => void;
  /** The demo box's CSS aspect ratio. */
  ratio?: string;
}) {
  const animation = choice !== "none" && isAnimationEffect(choice);
  const label = choice === "none" ? "None" : animation ? ANIMATION_LABELS[choice] : TRANSITION_LABELS[choice as Exclude<TransitionChoice, "none">];
  const reducedMotion = useReducedMotion();
  const effect: TileEffect | null = choice === "none" ? null : (choice as TileEffect);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const renderer = useRef<TileRenderer | null>(null);
  const size = useRef({ width: 0, height: 0 });
  const frame = useRef<number | null>(null);
  /** Draws the demo at tile time `t` (`playing`: progress at `t` itself, at display cadence). */
  const drawAt = useRef<(t: number) => void>(() => undefined);

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const handle = acquireTileRenderer();
    renderer.current = handle;
    let time = TILE_REST_SEC;
    const draw = (t: number) => {
      time = t;
      handle.draw(element, { ...tileFrameAt(effect, t, { playing: true, reducedMotion }), ...size.current });
    };
    drawAt.current = draw;
    const measure = (width: number, height: number) => {
      const ratio = window.devicePixelRatio || 1;
      size.current = { width: Math.round(width * ratio), height: Math.round(height * ratio) };
    };
    measure(element.offsetWidth, element.offsetHeight);
    draw(time);
    const stopRestore = handle.onRestore(() => draw(time));
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        measure(entry.contentRect.width, entry.contentRect.height);
        draw(time);
      });
      observer.observe(element);
    }
    return () => {
      observer?.disconnect();
      stopRestore();
      drawAt.current = () => undefined;
      renderer.current = null;
      handle.release();
    };
  }, [effect, reducedMotion]);

  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    drawAt.current(TILE_REST_SEC);
  };
  const play = () => {
    if (reducedMotion || !effect || !renderer.current?.available || frame.current !== null) return;
    const begin = performance.now();
    const tick = (now: number) => {
      drawAt.current(tileTimeAt((now - begin) / 1000));
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  return (
    <chakra.button
      type="button"
      aria-label={label}
      aria-pressed={selected}
      aria-haspopup={lockTier && choice !== "none" ? "dialog" : undefined}
      {...(animation ? { "data-animation-tile": choice } : { "data-transition-tile": choice })}
      display="block"
      w="full"
      minW="0"
      p="1.5"
      textAlign="center"
      {...tileProps(selected ?? false)}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onPointerEnter={play}
      onPointerLeave={stop}
      onFocus={play}
      onBlur={stop}
      onClick={() => onPick(choice)}
    >
      <Box position="relative" w="full" borderRadius="8px" overflow="hidden" style={{ aspectRatio: ratio, isolation: "isolate", background: STILL_FALLBACK }}>
        <canvas ref={canvas} style={{ ...FILL, width: "100%", height: "100%", display: "block" }} />
        {choice === "none" ? (
          <Flex position="absolute" inset="0" align="center" justify="center" color="whiteAlpha.800" zIndex="30" aria-hidden>
            <Ban size={22} strokeWidth={1.5} />
          </Flex>
        ) : null}
      </Box>
      <Text mt="1.5" fontSize="12px" fontWeight="500" lineHeight="1.2" truncate>
        {label}
      </Text>
      <SelectedCheck show={selected === true} side="start" />
      {lockTier && choice !== "none" ? (
        <Flex position="absolute" top="2.5" insetEnd="2.5" zIndex="1" pointerEvents="none">
          <StudioLockGem tier={lockTier} size={12} />
        </Flex>
      ) : null}
    </chakra.button>
  );
}
