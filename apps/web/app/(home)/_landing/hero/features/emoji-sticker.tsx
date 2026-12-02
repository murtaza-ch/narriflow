"use client";

import { useEffect, useState } from "react";
import type { CaptionEmojiArt } from "@narriflow/caption-emoji/art";
import { CAPTION_EMOJI_BOX, CAPTION_EMOJI_GRID, resolveCaptionEmojiColour } from "@narriflow/caption-emoji/draw";

/** The pack's own palette ("Bubblegum") and the sticker backing, as the Emoji Layer draws them. */
const PALETTE = { a: "#ffe45c", b: "#ff4f9a", c: "#ffffff" };
const STICKER_WHITE = "#FFFFFF";
/** The Emoji Layer's hard shadow: 4% of the emoji's size, down and right. */
const SHADOW = 0.04 * CAPTION_EMOJI_GRID;

const cache = new Map<string, CaptionEmojiArt>();
const pending = new Map<string, Promise<void>>();

/** Loads the art for `ids` once each (its shard is fetched on demand). */
export function preloadEmojiArt(ids: readonly string[]): Promise<void> {
  const missing = ids.filter((id) => !cache.has(id) && !pending.has(id));
  if (missing.length > 0) {
    const load = import("@narriflow/caption-emoji/art")
      .then((module) => module.loadCaptionEmojiArt(missing))
      .then((art) => {
        for (const [id, entry] of art) cache.set(id, entry);
      })
      .catch(() => {
        // Offline or blocked: the sticker draws nothing and the next call asks again.
      })
      .finally(() => {
        for (const id of missing) pending.delete(id);
      });
    for (const id of missing) pending.set(id, load);
  }
  return Promise.all(ids.map((id) => pending.get(id))).then(() => undefined);
}

/**
 * One of Narriflow's caption emojis as a sticker: the outline as a hard shadow, the outline in white, then the colour
 * layers at the pack's palette, the way `caption-scene`'s Emoji Layer composes them. Draws nothing until its art loads.
 */
export function EmojiSticker({ id, className }: { id: string; className?: string }) {
  const [art, setArt] = useState<CaptionEmojiArt | null>(() => cache.get(id) ?? null);
  useEffect(() => {
    if (art) return;
    let live = true;
    void preloadEmojiArt([id]).then(() => {
      if (live) setArt(cache.get(id) ?? null);
    });
    return () => {
      live = false;
    };
  }, [art, id]);
  if (!art) return null;
  const pad = SHADOW + 0.5;
  const viewBox = `${CAPTION_EMOJI_BOX.x} ${CAPTION_EMOJI_BOX.y} ${CAPTION_EMOJI_BOX.width + pad} ${CAPTION_EMOJI_BOX.height + pad}`;
  return (
    <svg className={className} viewBox={viewBox} aria-hidden="true">
      <path d={art.outline} fill="#000000" fillOpacity={0.85} transform={`translate(${SHADOW} ${SHADOW})`} />
      <path d={art.outline} fill={STICKER_WHITE} />
      {art.layers.map((layer, index) => {
        const fill = resolveCaptionEmojiColour(layer.colour, PALETTE, 0);
        if (!fill) return null;
        return <path key={index} d={layer.d} fill={fill} fillOpacity={layer.alpha ?? 1} />;
      })}
    </svg>
  );
}
