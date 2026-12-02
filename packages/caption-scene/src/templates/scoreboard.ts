import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Scoreboard (`samples/templates/m93-scoreboard.js`): not ported yet; it draws the placeholder line.
 */

export const SCOREBOARD_DEMO: DemoScript = {
  lines: [
    "nobody:b is:m coming:b to:m save:b you:b",
    "so:m start:b right:m now:h@560",
    "just:m one:b percent:b better:b",
    "consistency:b beats:b talent:h@600",
    "make:b it:m count:h@520",
    "win:h@480 today:b",
  ],
  options: { rate: 200, gap: 22, cueGap: 210, tail: 300, lead: 330 },
};

export const scoreboardProgram: SceneProgram = placeholderProgram;
