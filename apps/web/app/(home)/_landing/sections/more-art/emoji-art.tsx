"use client";

import { useEffect, useState } from "react";
import type { CaptionEmojiArt } from "@narriflow/caption-emoji/art";
import { CAPTION_EMOJI_BOX, CAPTION_EMOJI_GRID, resolveCaptionEmojiColour } from "@narriflow/caption-emoji/draw";

/** The pack's own palette ("Bubblegum") and sticker backing, as the caption Emoji Layer draws them. */
const PALETTE = { a: "#ffe45c", b: "#ff4f9a", c: "#ffffff" };
/** The Emoji Layer's hard shadow: 4% of the emoji's size, down and right. */
const SHADOW = 0.04 * CAPTION_EMOJI_GRID;
const PAD = SHADOW + 0.5;
const VIEW_BOX = `${CAPTION_EMOJI_BOX.x} ${CAPTION_EMOJI_BOX.y} ${CAPTION_EMOJI_BOX.width + PAD} ${CAPTION_EMOJI_BOX.height + PAD}`;

/**
 * One of Narriflow's own caption emojis, drawn from the art the Emoji Layer burns into a clip. Draws nothing
 * until loaded.
 */
export function EmojiArt({ id, className }: { id: string; className?: string }) {
  const [art, setArt] = useState<CaptionEmojiArt | null>(null);
  useEffect(() => {
    let live = true;
    import("@narriflow/caption-emoji/art")
      .then((module) => module.loadCaptionEmojiArt([id]))
      .then((loaded) => {
        if (live) setArt(loaded.get(id) ?? null);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <svg className={className} viewBox={VIEW_BOX} aria-hidden="true">
      {art ? (
        <>
          <path d={art.outline} fill="#000000" fillOpacity={0.85} transform={`translate(${SHADOW} ${SHADOW})`} />
          <path d={art.outline} fill="#ffffff" />
          {art.layers.map((layer, at) => {
            const fill = resolveCaptionEmojiColour(layer.colour, PALETTE, 0);
            return fill ? <path key={at} d={layer.d} fill={fill} fillOpacity={layer.alpha ?? 1} /> : null;
          })}
        </>
      ) : null}
    </svg>
  );
}
