import type { PathCmd } from "@narriflow/caption-scene";

/**
 * A pointing hand: an original vector "tap" cursor, the companion of `cursorPath` (pointer.ts) for
 * demonstrations where a finger presses a control. One closed outline (index finger up, three folded
 * knuckles, thumb out to the left), drawn on a 24-unit grid and scaled so it is `size` px tall, with the
 * fingertip at (0, 0): place it on the target and pivot a press about the tip. Fill it and stroke it in a
 * contrasting colour, as the arrow cursor is.
 */
export function handCursorPath(size: number): PathCmd[] {
  const k = size / 24;
  const path: PathCmd[] = [
    ["M", -2.3, 2.3],
    ["C", -2.3, 1, -1.3, 0, 0, 0],
    ["C", 1.3, 0, 2.3, 1, 2.3, 2.3],
    ["L", 2.3, 10.2],
    ["C", 2.6, 8.8, 5.5, 8.8, 5.7, 10.6],
    ["C", 6.1, 9.4, 8.9, 9.5, 9, 11.4],
    ["C", 9.6, 10.6, 12, 11, 11.8, 13],
    ["L", 11.6, 17.6],
    ["C", 11.4, 21.4, 9.2, 23.6, 6, 23.6],
    ["L", 1.2, 23.6],
    ["C", -1.4, 23.6, -2.9, 22.2, -3.9, 20.5],
    ["L", -7.5, 14.6],
    ["C", -8.3, 13.2, -7.7, 12, -6.6, 11.8],
    ["C", -5.6, 11.6, -4.6, 12.2, -3.8, 13.2],
    ["L", -2.3, 15],
    ["Z"],
  ];
  return path.map((command): PathCmd => {
    switch (command[0]) {
      case "Z": return command;
      case "C": return ["C", command[1] * k, command[2] * k, command[3] * k, command[4] * k, command[5] * k, command[6] * k];
      default: return [command[0], command[1] * k, command[2] * k];
    }
  });
}

/** An upward chevron `width` × `height` centred on (0, 0), its arms `thickness` thick (measured vertically). */
export function chevronUpPath(width: number, height: number, thickness: number): PathCmd[] {
  const w = width / 2;
  const h = height / 2;
  return [["M", -w, h - thickness], ["L", 0, -h], ["L", w, h - thickness], ["L", w, h], ["L", 0, -h + thickness], ["L", -w, h], ["Z"]];
}
