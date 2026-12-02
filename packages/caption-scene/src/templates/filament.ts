import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Filament (`samples/templates/m106-filament.js`): not ported yet; it draws the placeholder line.
 */

export const FILAMENT_DEMO: DemoScript = {
  lines: [
    "stop:b playing:b it:m safe:b",
    "every:b run:b gets:m CLEANER:h@560",
    "LOCK:h@520 in:b",
    "the:m grind:b is:m the:m GAME:h@560",
    "one:b more:b round:b",
  ],
  options: { rate: 215, gap: 40, cueGap: 240, tail: 700, lead: 300 },
};

export const filamentProgram: SceneProgram = placeholderProgram;
