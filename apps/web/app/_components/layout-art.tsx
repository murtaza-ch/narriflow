"use client";

import { Box, chakra, Text } from "@chakra-ui/react";
import { Check } from "lucide-react";
import type { ClipAspectRatio, FitCropRatio, LayoutKind } from "@narriflow/validators";
import { useId, type ReactNode } from "react";

/**
 * Thumbnails for the seven layouts (Fill, Fit, Split, Three, Four, ScreenShare, Gameplay), modelled on OpusClip's
 * brand-kit thumbnails: people on a blue backdrop, composed as each layout composes the frame. Shared by the
 * Studio layout menu, the brand kit and the landing page. The art is illustration, like footage: the same in light
 * and dark mode.
 */

/**
 * A thumbnail's label size. The longest name, ScreenShare, measures 66.4px in Geist Sans medium at 11px, so a tile
 * must be at least 68px wide to show every name in full (the labels never truncate).
 */
export const LAYOUT_LABEL_FONT_PX = 11;

/** What a tile shows: one of four people, a shared screen, or a game. */
export type LayoutArtContent = { kind: "person"; person: 0 | 1 | 2 | 3 } | { kind: "screen" } | { kind: "game" };
/** A tile as fractions of the canvas. */
export type LayoutArtTile = { x: number; y: number; width: number; height: number; content: LayoutArtContent };

const ASPECT_BOX: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 90, height: 160 },
  "16:9": { width: 160, height: 90 },
  "1:1": { width: 120, height: 120 },
  "4:5": { width: 96, height: 120 },
};

/** The footage's shape in Fit's tile: Original draws a 16:9 source. */
const FIT_CROP_SHAPE: Record<FitCropRatio, number> = { original: 16 / 9, "4:3": 4 / 3, "1:1": 1 };

const person = (index: 0 | 1 | 2 | 3): LayoutArtContent => ({ kind: "person", person: index });
const tile = (x: number, y: number, width: number, height: number, content: LayoutArtContent): LayoutArtTile => ({ x, y, width, height, content });

/**
 * The tiles a layout draws, in tile order (fable-advice.md §2.3, on a portrait canvas). Fit's tile is the source cut
 * to `fitCrop` (Original is 16:9) at full width, centred; when that would cover most of the canvas it keeps its
 * shape and shrinks so the backdrop still shows around it.
 */
export function layoutArtTiles(kind: LayoutKind, aspect: ClipAspectRatio = "9:16", fitCrop: FitCropRatio = "original"): LayoutArtTile[] {
  switch (kind) {
    case "fill":
      return [tile(0, 0, 1, 1, person(0))];
    case "fit": {
      const box = ASPECT_BOX[aspect];
      const shape = FIT_CROP_SHAPE[fitCrop];
      const height = Math.min(box.width / shape, box.height * 0.7);
      const width = height * shape;
      return [tile((1 - width / box.width) / 2, (1 - height / box.height) / 2, width / box.width, height / box.height, person(0))];
    }
    case "split":
      return [tile(0, 0, 1, 0.5, person(0)), tile(0, 0.5, 1, 0.5, person(1))];
    case "three":
      return [tile(0, 0, 1, 0.5, person(0)), tile(0, 0.5, 0.5, 0.5, person(1)), tile(0.5, 0.5, 0.5, 0.5, person(2))];
    case "four":
      return [tile(0, 0, 0.5, 0.5, person(0)), tile(0.5, 0, 0.5, 0.5, person(1)), tile(0, 0.5, 0.5, 0.5, person(2)), tile(0.5, 0.5, 0.5, 0.5, person(3))];
    case "screenshare":
      return [tile(0, 0, 1, 0.5, person(0)), tile(0, 0.5, 1, 0.5, { kind: "screen" })];
    case "gameplay":
      return [tile(0, 0, 1, 0.3, person(0)), tile(0, 0.3, 1, 0.7, { kind: "game" })];
  }
}

/** Four people, each on their own blue backdrop. */
const PEOPLE = [
  { sky: ["#4A63FF", "#2133C9"], skin: "#E9B993", hair: "#2A1C14", shirt: "#F3F4F6" },
  { sky: ["#6AA2FF", "#2F5FE0"], skin: "#C68A62", hair: "#111317", shirt: "#FFB547" },
  { sky: ["#5E57F0", "#2A239F"], skin: "#8C5B3E", hair: "#16110D", shirt: "#FF7A66" },
  { sky: ["#3E8BF2", "#1D4FB8"], skin: "#F0C9A6", hair: "#7A4524", shirt: "#1D2430" },
] as const;

/**
 * One person, head and shoulders, framed in a tile as AI framing would: the head a little above the middle, the
 * shoulders running out of the bottom.
 */
function Person({ index, x, y, width, height }: { index: 0 | 1 | 2 | 3; x: number; y: number; width: number; height: number }) {
  const look = PEOPLE[index];
  const scale = Math.min(width * 1.05, height * 0.9) / 100;
  const headX = x + width / 2;
  const headY = y + height * 0.45;
  return (
    <g transform={`translate(${headX} ${headY}) scale(${scale}) translate(-50 -44)`}>
      <path d="M4 200 L4 96 C4 78 22 68 50 68 C78 68 96 78 96 96 L96 200 Z" fill={look.shirt} />
      <rect x="42" y="54" width="16" height="18" rx="6" fill={look.skin} />
      <circle cx="50" cy="44" r="17" fill={look.skin} />
      <path d="M32 46 C30 28 40 21 51 21 C62 21 70 28 68 44 C64 37 57 34 48 35 C40 36 35 40 32 46 Z" fill={look.hair} />
    </g>
  );
}

function Screen({ x, y, width, height }: { x: number; y: number; width: number; height: number }) {
  const inset = Math.min(width, height) * 0.12;
  const w = width - inset * 2;
  const h = height - inset * 2;
  const left = x + inset;
  const top = y + inset;
  const bar = h * 0.14;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} fill="#1A1F2B" />
      <rect x={left} y={top} width={w} height={h} rx={h * 0.06} fill="#F3F4F6" />
      <rect x={left} y={top} width={w} height={bar} rx={h * 0.06} fill="#DADDE3" />
      {[0, 1, 2].map((dot) => (
        <circle key={dot} cx={left + bar * (0.7 + dot * 0.7)} cy={top + bar / 2} r={bar * 0.2} fill="#9AA1AD" />
      ))}
      <rect x={left + w * 0.08} y={top + bar + h * 0.12} width={w * 0.36} height={h * 0.5} rx={h * 0.04} fill="#2438E8" />
      <rect x={left + w * 0.52} y={top + bar + h * 0.12} width={w * 0.4} height={h * 0.08} rx={h * 0.04} fill="#9AA1AD" />
      <rect x={left + w * 0.52} y={top + bar + h * 0.3} width={w * 0.3} height={h * 0.08} rx={h * 0.04} fill="#C4C8D0" />
      <rect x={left + w * 0.52} y={top + bar + h * 0.48} width={w * 0.36} height={h * 0.08} rx={h * 0.04} fill="#C4C8D0" />
    </g>
  );
}

function Game({ x, y, width, height, id }: { x: number; y: number; width: number; height: number; id: string }) {
  const ground = y + height * 0.62;
  const block = width / 9;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height} fill={`url(#${id}-game-sky)`} />
      <rect x={x} y={ground} width={width} height={block * 0.6} fill="#4CAF50" />
      <rect x={x} y={ground + block * 0.6} width={width} height={y + height - ground} fill="#8B5A2B" />
      {[1, 4, 7].map((column) => (
        <rect key={column} x={x + block * column} y={ground + block * 1.3} width={block} height={block * 0.8} fill="#6E4521" />
      ))}
      <rect x={x + block * 6.2} y={ground - block * 1.6} width={block * 0.5} height={block * 1.6} fill="#6E4521" />
      <rect x={x + block * 5.45} y={ground - block * 3.1} width={block * 2} height={block * 1.7} fill="#2E8B3E" />
      <rect x={x + block * 2} y={ground - block * 1.4} width={block * 0.8} height={block * 1.4} fill="#2438E8" />
      <rect x={x + block * 2} y={ground - block * 2.1} width={block * 0.8} height={block * 0.7} fill="#E9B993" />
    </g>
  );
}

/** A layout's art, filling its box at the canvas ratio; Fit draws its footage cut to `fitCrop`. */
export function LayoutArt({ kind, aspect = "9:16", fitCrop = "original" }: { kind: LayoutKind; aspect?: ClipAspectRatio; fitCrop?: FitCropRatio }) {
  const id = useId().replace(/:/g, "");
  const box = ASPECT_BOX[aspect];
  const tiles = layoutArtTiles(kind, aspect, fitCrop).map((entry) => ({
    ...entry,
    x: entry.x * box.width,
    y: entry.y * box.height,
    width: entry.width * box.width,
    height: entry.height * box.height,
  }));
  return (
    <svg viewBox={`0 0 ${box.width} ${box.height}`} width="100%" height="100%" preserveAspectRatio="xMidYMid slice" aria-hidden="true" data-layout-art={kind}>
      <defs>
        {PEOPLE.map((look, index) => (
          <linearGradient key={look.skin} id={`${id}-sky-${index}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={look.sky[0]} />
            <stop offset="1" stopColor={look.sky[1]} />
          </linearGradient>
        ))}
        <linearGradient id={`${id}-game-sky`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7CC4FF" />
          <stop offset="1" stopColor="#CDEBFF" />
        </linearGradient>
        <filter id={`${id}-blur`} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation={box.width * 0.06} />
        </filter>
        {tiles.map((entry, index) => (
          <clipPath key={index} id={`${id}-tile-${index}`}>
            <rect x={entry.x} y={entry.y} width={entry.width} height={entry.height} />
          </clipPath>
        ))}
      </defs>
      {kind === "fit" ? (
        // Fit's backdrop: the same footage scaled to cover the canvas, blurred and dimmed.
        <g>
          <g filter={`url(#${id}-blur)`}>
            <rect width={box.width} height={box.height} fill={`url(#${id}-sky-0)`} />
            <Person index={0} x={-box.width * 0.5} y={-box.height * 0.1} width={box.width * 2} height={box.height * 1.2} />
          </g>
          <rect width={box.width} height={box.height} fill="#0E1013" opacity="0.35" />
        </g>
      ) : null}
      {tiles.map((entry, index) => (
        <g key={index} clipPath={`url(#${id}-tile-${index})`} data-tile={entry.content.kind}>
          {entry.content.kind === "person" ? (
            <>
              <rect x={entry.x} y={entry.y} width={entry.width} height={entry.height} fill={`url(#${id}-sky-${entry.content.person})`} />
              <Person index={entry.content.person} x={entry.x} y={entry.y} width={entry.width} height={entry.height} />
            </>
          ) : entry.content.kind === "screen" ? (
            <Screen x={entry.x} y={entry.y} width={entry.width} height={entry.height} />
          ) : (
            <Game x={entry.x} y={entry.y} width={entry.width} height={entry.height} id={id} />
          )}
        </g>
      ))}
    </svg>
  );
}

/**
 * A layout thumbnail that toggles: the art at the canvas ratio with its name below. Selected shows the accent
 * outline and a check, as the brand kit's other thumbnails do.
 */
export function LayoutThumb({
  kind,
  label,
  aspect = "9:16",
  selected,
  onToggle,
}: {
  kind: LayoutKind;
  label: string;
  aspect?: ClipAspectRatio;
  selected: boolean;
  onToggle: () => void;
}) {
  return (
    <SelectableThumb aspect={aspect} label={label} selected={selected} aria-pressed={selected} onClick={onToggle}>
      <LayoutArt kind={kind} aspect={aspect} />
    </SelectableThumb>
  );
}

/**
 * One choice of Fit's crop ratio: the Fit art with its footage cut to `crop`. A radio inside a `radiogroup`, since
 * exactly one crop ratio is chosen.
 */
export function FitCropThumb({
  crop,
  label,
  aspect = "9:16",
  selected,
  onSelect,
}: {
  crop: FitCropRatio;
  label: string;
  aspect?: ClipAspectRatio;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <SelectableThumb aspect={aspect} label={label} selected={selected} role="radio" aria-checked={selected} onClick={onSelect}>
      <LayoutArt kind="fit" aspect={aspect} fitCrop={crop} />
    </SelectableThumb>
  );
}

function SelectableThumb({
  aspect,
  label,
  selected,
  children,
  ...button
}: {
  aspect: ClipAspectRatio;
  label: string;
  selected: boolean;
  children: ReactNode;
  onClick: () => void;
  role?: "radio";
  "aria-pressed"?: boolean;
  "aria-checked"?: boolean;
}) {
  const box = ASPECT_BOX[aspect];
  return (
    <chakra.button
      type="button"
      display="flex"
      flexDirection="column"
      alignItems="stretch"
      gap="1.5"
      w="full"
      minW="0"
      cursor="pointer"
      textAlign="center"
      borderRadius="l2"
      _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "2px" }}
      {...button}
    >
      <Box
        position="relative"
        aspectRatio={`${box.width} / ${box.height}`}
        borderRadius="l2"
        overflow="hidden"
        outline="2px solid"
        outlineColor={selected ? "accent.solid" : "transparent"}
        outlineOffset="2px"
        transition="outline-color 150ms ease"
      >
        {children}
        {selected ? (
          <Box
            position="absolute"
            top="1"
            right="1"
            display="flex"
            alignItems="center"
            justifyContent="center"
            boxSize="18px"
            borderRadius="full"
            bg="accent.solid"
            color="accent.contrast"
            data-selected-check=""
          >
            <Check size={12} strokeWidth={3} aria-hidden />
          </Box>
        ) : null}
      </Box>
      <Text fontSize={`${LAYOUT_LABEL_FONT_PX}px`} fontWeight="500" color={selected ? "fg" : "fg.muted"} whiteSpace="nowrap">
        {label}
      </Text>
    </chakra.button>
  );
}
