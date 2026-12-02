import type { DemoScript } from "../demo";
import type { SceneProgram } from "../input";
import { placeholderProgram } from "./placeholder";

/**
 * Controller (`samples/templates/m88-controller.js`): not ported yet; it draws the placeholder line.
 */

export const CONTROLLER_DEMO: DemoScript = {
  lines: [
    "stop:b waiting:b ready:h@500 is:m a:m myth:b",
    "play:b it:m like:m you:b mean:b it:m",
    "fear:h@470 is:m just:m noise:b",
    "one:b more:b round:h@520",
    "no:b excuses:b",
  ],
  options: { rate: 190, gap: 30, cueGap: 420, tail: 300, lead: 300 },
};

export const controllerProgram: SceneProgram = placeholderProgram;
