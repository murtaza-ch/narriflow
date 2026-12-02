import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Overdrive (`samples/templates/m103-overdrive.js`): not ported yet; it draws the placeholder line.
 */

export const OVERDRIVE_DEMO: DemoScript = {
  lines: [
    "you:b have:b to:m COMMIT:h@600",
    "no:b brakes:b no:m excuses:b",
    "just:b SEND:h@560 it:m",
    "win:b the:m next:b corner:b",
    "FASTER:h@640",
  ],
  options: { rate: 225, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

export const overdriveProgram: SceneProgram = placeholderProgram;
