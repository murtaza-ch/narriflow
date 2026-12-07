import {
  ANIMATION_TYPES,
  type AnimationBlock,
  type AnimationType,
  AUTO_ZOOM_STYLES,
  type AutoZoomStyle,
  FLOAT_SLACK,
  PICTURE_EFFECT_LIMITS,
  roundMs,
  type StudioAnimations,
  studioAnimationsEqual,
} from "@narriflow/validators";

/**
 * The Animation tab's and the animation lane's edits as pure functions (decisions.md D6, D8). Every time is base edited
 * seconds, the unit `studioEdits.animations.blocks` stores, so none of this needs a DOM or the composition clock: the
 * callers map the playhead and the pointer first (`compositeToBaseEdited`, which anchors a time inside an inserted Scene
 * Block to its anchor).
 *
 * Each function returns the next blocks or animations, or the same object when nothing would change, so a caller writes
 * one undo step per gesture and none for a no-op. Blocks stay sorted, never overlap and last at least
 * `animationMinSec`, which is what `studioAnimationsSchema` checks.
 */

export const ANIMATION_LABELS: Record<AnimationType, string> = {
  "cross-fade": "Cross fade",
  "cross-zoom": "Cross zoom",
  "zoom-in": "Zoom in",
  "zoom-out": "Zoom out",
  "fade-in": "Fade in",
  "fade-out": "Fade out",
  "punch-in": "Punch in",
  "slow-push": "Slow push",
};

/** The custom animations a tile inserts, in OpusClip's order. Punch in and Slow push are Auto zoom's styles. */
export const CUSTOM_ANIMATION_ORDER = ANIMATION_TYPES.filter(
  (type): type is Exclude<AnimationType, AutoZoomStyle> => !(AUTO_ZOOM_STYLES as readonly string[]).includes(type),
);

export const isAutoZoomStyle = (type: AnimationType): type is AutoZoomStyle => (AUTO_ZOOM_STYLES as readonly string[]).includes(type);

const MIN_SEC = PICTURE_EFFECT_LIMITS.animationMinSec;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

// ── Insert ──────────────────────────────────────────────────────────────────

export type AnimationInsert =
  | { readonly ok: true; readonly blocks: AnimationBlock[]; readonly block: AnimationBlock }
  | { readonly ok: false; readonly reason: "limit" | "no-room" };

/**
 * A tile click: a manual block at the playhead, `animationDefaultSec` long or the free space if that is less. With the
 * playhead inside a block the new one goes in the free space right after it. Under `animationMinSec` of free space, or
 * at the block cap, it writes nothing.
 */
export function insertAnimationBlock(input: {
  blocks: readonly AnimationBlock[];
  type: AnimationType;
  playheadSec: number;
  clipDurationSec: number;
  newId: string;
}): AnimationInsert {
  const { blocks, clipDurationSec } = input;
  if (blocks.length >= PICTURE_EFFECT_LIMITS.animationBlocks) return { ok: false, reason: "limit" };
  const playhead = clamp(input.playheadSec, 0, clipDurationSec);
  // Half-open, so a block's start belongs to it and its end to the free space after it.
  const under = blocks.find((block) => playhead >= block.startSec && playhead < block.endSec);
  const previous = blocks.filter((block) => block !== under && block.endSec <= playhead + FLOAT_SLACK).at(-1);
  const startSec = under ? under.endSec : Math.max(roundMs(playhead), previous?.endSec ?? 0);
  const next = blocks.find((block) => block !== under && block.startSec >= startSec - FLOAT_SLACK);
  const limitSec = next ? next.startSec : clipDurationSec;
  const freeSec = limitSec - startSec;
  if (freeSec < MIN_SEC - FLOAT_SLACK) return { ok: false, reason: "no-room" };
  const endSec = Math.min(limitSec, roundMs(startSec + Math.min(PICTURE_EFFECT_LIMITS.animationDefaultSec, freeSec)));
  const block: AnimationBlock = { id: input.newId, type: input.type, startSec, endSec, auto: false };
  const result = [...blocks];
  result.splice(next ? blocks.indexOf(next) : blocks.length, 0, block);
  return { ok: true, blocks: result, block };
}

// ── Move and resize ─────────────────────────────────────────────────────────

export interface AnimationRange {
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * Where a dragged block lands. The free gaps (between the other blocks and the clip edges) that fit its length are the
 * candidates; the block goes to the one nearest the pointer, so dragging across a neighbour lands on its far side. Inside
 * that gap the start follows the drag (`desiredStartSec`), clamped so the block stays whole. When no gap fits, the block
 * keeps its place.
 */
export function moveAnimationBlock(
  blocks: readonly AnimationBlock[],
  id: string,
  desiredStartSec: number,
  pointerSec: number,
  clipDurationSec: number,
): AnimationRange | null {
  const block = blocks.find((candidate) => candidate.id === id);
  if (!block) return null;
  const unchanged: AnimationRange = { startSec: block.startSec, endSec: block.endSec };
  const lengthSec = block.endSec - block.startSec;
  const gaps: { from: number; to: number }[] = [];
  let cursor = 0;
  for (const other of blocks) {
    if (other.id === id) continue;
    gaps.push({ from: cursor, to: other.startSec });
    cursor = other.endSec;
  }
  gaps.push({ from: cursor, to: Math.max(cursor, clipDurationSec) });

  let best: { startSec: number; to: number; distance: number; offset: number } | null = null;
  for (const gap of gaps) {
    if (gap.to - gap.from < lengthSec - FLOAT_SLACK) continue;
    const distance = pointerSec < gap.from ? gap.from - pointerSec : pointerSec > gap.to ? pointerSec - gap.to : 0;
    const startSec = clamp(roundMs(clamp(desiredStartSec, gap.from, gap.to - lengthSec)), gap.from, gap.to - lengthSec);
    const offset = Math.abs(startSec - desiredStartSec);
    if (!best || distance < best.distance - FLOAT_SLACK || (Math.abs(distance - best.distance) <= FLOAT_SLACK && offset < best.offset - FLOAT_SLACK)) {
      best = { startSec, to: gap.to, distance, offset };
    }
  }
  if (!best) return unchanged;
  const endSec = Math.min(best.to, roundMs(best.startSec + lengthSec));
  if (endSec - best.startSec < MIN_SEC - FLOAT_SLACK) return unchanged;
  return { startSec: best.startSec, endSec };
}

/** An edge drag: clamped to the neighbours, the clip edges and the minimum length. Null when the block is not there. */
export function resizeAnimationBlock(
  blocks: readonly AnimationBlock[],
  id: string,
  edge: "start" | "end",
  desiredSec: number,
  clipDurationSec: number,
): AnimationRange | null {
  const index = blocks.findIndex((candidate) => candidate.id === id);
  const block = blocks[index];
  if (!block) return null;
  const previousEndSec = blocks[index - 1]?.endSec ?? 0;
  const nextStartSec = blocks[index + 1]?.startSec ?? clipDurationSec;
  if (edge === "start") {
    const maxSec = block.endSec - MIN_SEC;
    if (maxSec < previousEndSec) return { startSec: block.startSec, endSec: block.endSec };
    return { startSec: clamp(roundMs(desiredSec), previousEndSec, maxSec), endSec: block.endSec };
  }
  const minSec = block.startSec + MIN_SEC;
  if (nextStartSec < minSec) return { startSec: block.startSec, endSec: block.endSec };
  return { startSec: block.startSec, endSec: clamp(roundMs(desiredSec), minSec, nextStartSec) };
}

/** Gives one block a new range, keeping its id, type and `auto`, and the list sorted. The same list when nothing moved. */
export function setAnimationBlockRange(blocks: readonly AnimationBlock[], id: string, range: AnimationRange): AnimationBlock[] {
  const current = blocks.find((block) => block.id === id);
  if (!current || (current.startSec === range.startSec && current.endSec === range.endSec)) return blocks as AnimationBlock[];
  return blocks.map((block) => (block.id === id ? { ...block, ...range } : block)).sort((a, b) => a.startSec - b.startSec);
}

export function removeAnimationBlock(blocks: readonly AnimationBlock[], id: string): AnimationBlock[] {
  return blocks.some((block) => block.id === id) ? blocks.filter((block) => block.id !== id) : (blocks as AnimationBlock[]);
}

/** Retypes one block (the right-click style switch on an auto block). It stays auto. */
export function retypeAnimationBlock(blocks: readonly AnimationBlock[], id: string, type: AnimationType): AnimationBlock[] {
  const current = blocks.find((block) => block.id === id);
  if (!current || current.type === type) return blocks as AnimationBlock[];
  return blocks.map((block) => (block.id === id ? { ...block, type } : block));
}

// ── Auto zoom ───────────────────────────────────────────────────────────────

const settled = (before: StudioAnimations, after: StudioAnimations): StudioAnimations => (studioAnimationsEqual(before, after) ? before : after);

/**
 * Turning Auto zoom on: the manual blocks plus the planned ones, sorted. Leftover auto blocks (the toggle can be on with
 * some left after an export lock cleared the rest) are replaced. It is on even when nothing was planned.
 */
export function turnAutoZoomOn(animations: StudioAnimations, planned: readonly AnimationBlock[]): StudioAnimations {
  const manual = animations.blocks.filter((block) => !block.auto);
  const blocks = [...manual, ...planned].sort((a, b) => a.startSec - b.startSec);
  return settled(animations, { autoZoom: { ...animations.autoZoom, enabled: true }, blocks });
}

/** Turning it off removes every auto block and only those. Always allowed. */
export function turnAutoZoomOff(animations: StudioAnimations): StudioAnimations {
  return settled(animations, {
    autoZoom: { ...animations.autoZoom, enabled: false },
    blocks: animations.blocks.some((block) => block.auto) ? animations.blocks.filter((block) => !block.auto) : animations.blocks,
  });
}

/** A style change: stored while Auto zoom is off, and while it is on every auto block takes the style. */
export function setAutoZoomStyle(animations: StudioAnimations, style: AutoZoomStyle): StudioAnimations {
  const blocks = animations.autoZoom.enabled
    ? animations.blocks.map((block) => (block.auto && block.type !== style ? { ...block, type: style } : block))
    : animations.blocks;
  return settled(animations, { autoZoom: { ...animations.autoZoom, style }, blocks });
}

/** Whether a style change while Auto zoom is on retypes anything: only then does it need `editor.transitions`. */
export const styleChangeRetypes = (animations: StudioAnimations, style: AutoZoomStyle): boolean =>
  animations.autoZoom.enabled && animations.blocks.some((block) => block.auto && block.type !== style);

/**
 * The B-roll the plan draws, in base edited seconds, which Auto zoom keeps clear of: the visual B-roll placements, else
 * the manual stock clip's window (the plan input's `assets.broll.placements`).
 */
export function autoZoomBrollRanges(input: {
  visualBroll: readonly AnimationRange[];
  manualWindow: AnimationRange | null;
}): AnimationRange[] {
  if (input.visualBroll.length > 0) return input.visualBroll.map(({ startSec, endSec }) => ({ startSec, endSec }));
  return input.manualWindow ? [{ startSec: input.manualWindow.startSec, endSec: input.manualWindow.endSec }] : [];
}
