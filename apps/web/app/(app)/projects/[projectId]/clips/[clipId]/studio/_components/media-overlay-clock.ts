import type { EditorDocument } from "@narriflow/validators";
import { baseEditedRangeToCompositeRanges, compositeToBaseEdited } from "./studio-editing-session";

/**
 * Where a layer placed by the playhead or a pointer lands (plan §5.4, "Where 'at the playhead' is").
 * Overlays and Music Blocks are stored in base edited seconds; the playhead and the timeline run on the
 * composition clock, which also plays the inserted Scene Blocks.
 */

type SceneTimed = Pick<EditorDocument, "sceneBlocks">;

/**
 * The base edited time for a composition time. Before, between and after inserted scenes it is the
 * composition time less the scenes already played; inside a scene it is that scene's base anchor, so
 * the layer starts right after the scene. Music drops use it too.
 */
export function overlayBaseTimeAt(document: SceneTimed, compositeSec: number): number {
  return compositeToBaseEdited(document as EditorDocument, compositeSec);
}

/**
 * Where an overlay shows on the composition clock: one slice per stretch between inserted scenes (it is
 * hidden while a scene plays), and the span from the first slice's start to the last one's end, which
 * the lane draws as one block.
 */
export function overlayCompositeSpan(
  document: SceneTimed,
  overlay: { readonly startSec: number; readonly endSec: number },
): { startSec: number; endSec: number; slices: { startSec: number; endSec: number }[] } | null {
  const slices = baseEditedRangeToCompositeRanges(document as EditorDocument, overlay.startSec, overlay.endSec).map(({ startSec, endSec }) => ({ startSec, endSec }));
  const first = slices[0];
  const last = slices.at(-1);
  if (!first || !last) return null;
  return { startSec: first.startSec, endSec: last.endSec, slices };
}
