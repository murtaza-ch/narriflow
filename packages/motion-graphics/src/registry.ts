import type { GraphicProgram } from "./contract";
import { chatPairProgram } from "./families/chat-pair";
import { commentCardProgram } from "./families/comment-card";
import { metricCardProgram } from "./families/metric-card";
import { textPostProgram } from "./families/text-post";

/** Every family program, by family id. A new family is one file in `families/` and one line here. */
export const MOTION_GRAPHIC_PROGRAMS: ReadonlyMap<string, GraphicProgram> = new Map(
  [
    metricCardProgram,
    commentCardProgram,
    textPostProgram,
    chatPairProgram,
  ].map((program) => [program.family, program]),
);

export function motionGraphicProgram(family: string): GraphicProgram | undefined {
  return MOTION_GRAPHIC_PROGRAMS.get(family);
}
