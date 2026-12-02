import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Alloy (`samples/templates/m104-alloy.js`): not ported yet; it draws the placeholder line.
 */

export const ALLOY_DEMO: DemoScript = {
  lines: [
    "this:m combo:b is:m INSANE:h@560",
    "nobody:b saw:b it:m coming:b",
    "watch:b the:m REPLAY:h@600",
    "run:b it:m back:b",
    "that:m was:m LEGENDARY:h@720",
  ],
  options: { rate: 230, gap: 40, cueGap: 200, tail: 700, lead: 200 },
};

export const alloyProgram: SceneProgram = placeholderProgram;
