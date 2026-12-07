"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Box, chakra, Flex, Text } from "@chakra-ui/react";
import { Ban } from "lucide-react";
import type { AnimationType, PricingTier } from "@narriflow/validators";
import { PictureEffectCovers, PictureEffectStage, usePictureEffectPainter } from "../picture-effect-painter";
import { ANIMATION_LABELS } from "../animation-commands";
import { TRANSITION_LABELS, type TransitionChoice } from "../transition-commands";
import { compiledTilePreview, isAnimationEffect, TILE_REST_SEC, tileShowsIncoming, tileTimeAt } from "../transition-tile-preview";
import { StudioLockGem } from "../studio-lock-gem";
import { SelectedCheck, tileProps } from "./panel-ui";

/**
 * One tile of the effect grid: a live demo of the plan's own effect over two neutral stills (the clip's frames are
 * behind a seek queue, not cheap to reach). At rest it shows the effect a third of the way in; it plays while pointed
 * at or focused. Painting is imperative (rAF and direct style writes through the preview's painter), so no React state
 * follows the demo's clock.
 */

const STILL_A = {
  background:
    "radial-gradient(circle at 50% 38%, rgba(255,255,255,0.55) 0 14%, transparent 15%), linear-gradient(160deg, #4a5d8a, #1d2742)",
} as const;
const STILL_B = {
  background:
    "radial-gradient(ellipse at 50% 62%, rgba(255,255,255,0.5) 0 20%, transparent 21%), linear-gradient(160deg, #d19a63, #7a3b45)",
} as const;
const FILL = { position: "absolute", inset: 0 } as const;

function createTileClock(initial: number) {
  let time = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => time,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: number) {
      if (next === time) return;
      time = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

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
  const clock = useMemo(() => createTileClock(TILE_REST_SEC), []);
  const compiled = useMemo(() => (choice === "none" ? null : compiledTilePreview(choice)), [choice]);
  const painter = usePictureEffectPainter({ clock, compiled, reducedMotion });
  const incoming = useRef<HTMLDivElement | null>(null);
  const frame = useRef<number | null>(null);

  useLayoutEffect(() => {
    const sync = () => {
      if (incoming.current) incoming.current.style.visibility = !animation && tileShowsIncoming(clock.getSnapshot()) ? "visible" : "hidden";
    };
    sync();
    return clock.subscribe(sync);
  }, [clock, animation]);

  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    clock.set(TILE_REST_SEC);
  };
  const play = () => {
    if (reducedMotion || !compiled || frame.current !== null) return;
    const begin = performance.now();
    const tick = (now: number) => {
      clock.set(tileTimeAt((now - begin) / 1000));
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
      <Box position="relative" w="full" borderRadius="8px" overflow="hidden" style={{ aspectRatio: ratio, isolation: "isolate" }}>
        <PictureEffectStage painter={painter}>
          <div style={{ ...FILL, ...STILL_A }} />
          <div ref={incoming} style={{ ...FILL, ...STILL_B, visibility: "hidden" }} />
        </PictureEffectStage>
        <PictureEffectCovers painter={painter} footage top={animation} />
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
