import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Momentum (`samples/templates/m91-momentum.js`): not ported yet; it draws the placeholder line.
 */

export const MOMENTUM_DEMO: DemoScript = {
  lines: [
    "ready:b to:m win:h@520",
    "one:m more:b round:b",
    "grind:h@560 beats:b talent:b",
    "never:m quit:h@480 again:b",
    "no:m excuses:b",
    "play:b like:m a:m legend:h@620",
  ],
  options: { rate: 170, gap: 25, cueGap: 110, tail: 330, lead: 170 },
};

export const momentumProgram: SceneProgram = placeholderProgram;
