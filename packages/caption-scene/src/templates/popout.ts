import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Popout (`samples/templates/m105-popout.js`): not ported yet; it draws the placeholder line.
 */

export const POPOUT_DEMO: DemoScript = {
  lines: [
    "one:b more:b TRY:h@520",
    "i:m almost:b had:b it:m",
    "that:m jump:b was:m INSANE:h@600",
    "okay:b we:m go:b again:b right:b now:b",
    "LEGEND:h@680",
  ],
  options: { rate: 230, gap: 40, cueGap: 220, tail: 700, lead: 300 },
};

export const popoutProgram: SceneProgram = placeholderProgram;
