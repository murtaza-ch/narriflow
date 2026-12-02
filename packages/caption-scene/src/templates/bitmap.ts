import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Bitmap (`samples/templates/m96-bitmap.js`): not ported yet; it draws the placeholder line.
 */

export const BITMAP_DEMO: DemoScript = {
  lines: [
    "stop:b waiting:b for:m permission:h@560",
    "nobody:b is:m watching:b",
    "start:h@500",
    "messy:b beats:b perfect:b and:m never:b",
    "first:b drafts:b can:m be:m bad:h@520",
  ],
  options: { rate: 190, gap: 25, cueGap: 340, tail: 130, lead: 220 },
};

export const bitmapProgram: SceneProgram = placeholderProgram;
