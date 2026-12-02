import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Clutch (`samples/templates/m90-clutch.js`): not ported yet; it draws the placeholder line.
 */

export const CLUTCH_DEMO: DemoScript = {
  lines: [
    "get:b rekt:h@540",
    "that's:m a:m clean:b clutch:h@560",
    "we:m never:b quit:b again:b",
    "one:b more:b round:h@520",
    "no:m rage:b just:m gg:h@480",
  ],
  options: { rate: 235, gap: 40, cueGap: 300, tail: 520, lead: 320 },
};

export const clutchProgram: SceneProgram = placeholderProgram;
