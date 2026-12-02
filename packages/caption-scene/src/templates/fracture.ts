import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Fracture (`samples/templates/m109-fracture.js`): not ported yet; it draws the placeholder line.
 */

export const FRACTURE_DEMO: DemoScript = {
  lines: [
    "it:m went:b DEAD:h@560 quiet:b",
    "then:b the:m lights:b went:b out:b",
    "I:b heard:b it:m BREATHING:h@640",
    "don't:b turn:b around:b",
    "just:b RUN:h@560",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

export const fractureProgram: SceneProgram = placeholderProgram;
