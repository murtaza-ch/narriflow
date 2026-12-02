import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Prism (`samples/templates/m111-prism.js`): not ported yet; it draws the placeholder line.
 */

export const PRISM_DEMO: DemoScript = {
  lines: [
    "watch:b this:b play:b",
    "he:m never:b saw:b it:m COMING:h@600",
    "full:b send:b",
    "that's:m how:b you:m CLUTCH:h@580",
    "no:b mercy:h@560",
  ],
  options: { rate: 215, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

export const prismProgram: SceneProgram = placeholderProgram;
