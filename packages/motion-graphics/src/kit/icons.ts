import { ellipsePath, type PathCmd, polygonPath, roundedRectPath, starPath } from "@narriflow/caption-scene";

/**
 * Original vector glyphs, drawn on a 24-unit grid centred on (0, 0) and scaled to `size` px. A glyph
 * is a filled `body` and, for two-tone glyphs, a `detail` drawn on top in a contrasting colour (two
 * pieces, never a translucent overlap). Platform marks (X, YouTube, Instagram, TikTok, Google G,
 * LinkedIn) join this file with the first family that draws them.
 */

export type IconName = "heart" | "comment" | "share" | "check" | "star" | "verified" | "arrow-up";

export interface IconDrawing {
  readonly body: PathCmd[];
  readonly detail?: PathCmd[];
}

const scalePath = (path: readonly PathCmd[], k: number): PathCmd[] =>
  path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] * k, command[2] * k, command[3] * k, command[4] * k, command[5] * k, command[6] * k];
      default: return [command[0], command[1] * k, command[2] * k];
    }
  });

/** A check mark as a filled chevron (no stroke, so both renderers draw it identically). */
const CHECK: readonly (readonly [number, number])[] = [[-7, 0.5], [-4.6, -1.9], [-2, 0.7], [5, -6.3], [7.4, -3.9], [-2, 5.5]];

const GLYPHS: Readonly<Record<IconName, () => IconDrawing>> = {
  heart: () => ({
    body: [
      ["M", 0, 9],
      ["C", -6, 4.6, -10.5, 1, -10.5, -3.6],
      ["C", -10.5, -7, -7.9, -9.4, -5, -9.4],
      ["C", -3, -9.4, -1.2, -8.3, 0, -6.5],
      ["C", 1.2, -8.3, 3, -9.4, 5, -9.4],
      ["C", 7.9, -9.4, 10.5, -7, 10.5, -3.6],
      ["C", 10.5, 1, 6, 4.6, 0, 9],
      ["Z"],
    ],
  }),
  comment: () => ({
    body: [...roundedRectPath(-10, -9, 20, 15, 5), ...polygonPath([[-5.5, 4], [0, 4], [-6, 10]])],
  }),
  share: () => ({
    // A right-pointing arrow whose shaft curves up from the lower left.
    body: [
      ["M", 2, -9.5],
      ["L", 10.5, -2],
      ["L", 2, 5.5],
      ["L", 2, 1.2],
      ["C", -3.6, 1.2, -7.4, 3, -10.5, 8],
      ["C", -9.6, 0.6, -5.4, -4.6, 2, -5.4],
      ["Z"],
    ],
  }),
  check: () => ({ body: polygonPath(CHECK) }),
  star: () => ({ body: starPath(5, 10.5, 4.4, 0, 0.8) }),
  verified: () => ({ body: starPath(12, 11, 9.2), detail: scalePath(polygonPath(CHECK), 0.78) }),
  "arrow-up": () => ({ body: polygonPath([[0, -10], [8.5, -1.5], [3, -1.5], [3, 10], [-3, 10], [-3, -1.5], [-8.5, -1.5]]) }),
};

/** `name` drawn `size` px tall (and wide), centred on (0, 0). */
export function icon(name: IconName, size: number): IconDrawing {
  const k = size / 24;
  const drawing = GLYPHS[name]();
  return { body: scalePath(drawing.body, k), ...(drawing.detail ? { detail: scalePath(drawing.detail, k) } : {}) };
}

/** A filled dot, for typing indicators and list bullets. */
export const dotPath = (radius: number): PathCmd[] => ellipsePath(0, 0, radius, radius);
