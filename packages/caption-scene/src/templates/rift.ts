import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Rift (`samples/templates/m102-rift.js`): not ported yet; it draws the placeholder line.
 */

export const RIFT_DEMO: DemoScript = {
  lines: [
    "I:m almost:b RAGE:h@560 quit:b",
    "then:b it:m finally:b clicked:b",
    "one:m more:b RUN:h@560",
    "it's:m not:m the:m lag:b it's:m YOU:h@560",
    "just:b keep:b playing:b",
  ],
  options: { rate: 240, gap: 40, cueGap: 200, tail: 600, lead: 300 },
};

export const riftProgram: SceneProgram = placeholderProgram;
