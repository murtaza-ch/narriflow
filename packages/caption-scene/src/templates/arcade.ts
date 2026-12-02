import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Arcade (`samples/templates/m89-arcade.js`): not ported yet; it draws the placeholder line.
 */

export const ARCADE_DEMO: DemoScript = {
  lines: [
    "press:b play:h@560",
    "right:m before:m the:m big:b win:h@600",
    "you:m just:m keep:b going:b",
    "one:b more:b try:h@600",
    "lets:b go:b",
    "level:b complete:h@720",
  ],
  options: { rate: 215, gap: 30, cueGap: 150, tail: 300, lead: 110 },
};

export const arcadeProgram: SceneProgram = placeholderProgram;
