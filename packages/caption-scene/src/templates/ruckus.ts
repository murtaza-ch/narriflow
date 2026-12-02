import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Ruckus (`samples/templates/m110-ruckus.js`): not ported yet; it draws the placeholder line.
 */

export const RUCKUS_DEMO: DemoScript = {
  lines: [
    "they:b said:b you:m were:m DONE:h@560",
    "never:b back:b down:b",
    "prove:b them:m WRONG:h@560",
    "this:b crowd:b goes:b WILD:h@540",
    "OWN:h@520 the:m moment:b@420",
  ],
  options: { rate: 235, gap: 30, cueGap: 170, tail: 820, lead: 110 },
};

export const ruckusProgram: SceneProgram = placeholderProgram;
