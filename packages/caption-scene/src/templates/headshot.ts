import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Headshot (`samples/templates/m94-headshot.js`): not ported yet; it draws the placeholder line.
 */

export const HEADSHOT_DEMO: DemoScript = {
  lines: [
    "aim:b for:m the:m HEAD:h@600",
    "never:b stop:b moving:b",
    "BOSS:h@560 down:b",
    "one:b shot:b one:m KILL:h@600",
    "stay:b sharp:b out:m there:b",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

export const headshotProgram: SceneProgram = placeholderProgram;
