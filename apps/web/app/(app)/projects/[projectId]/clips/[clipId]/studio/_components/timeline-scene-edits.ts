import { SCENE_BLOCK_MAX_DURATION_SEC, type SceneBlock } from "@narriflow/validators";

type SceneWriteCapabilities = Readonly<{ cards: boolean; images: boolean; videos: boolean; templates: boolean }>;
type ScenePlacement = Pick<SceneBlock, "id" | "anchorSec" | "durationSec">;

/** Whether this plan may edit the scene: its kind's capability, and the templates one for a template scene. */
export function canWriteSceneBlock(scene: Pick<SceneBlock, "content" | "templateSnapshot">, capabilities: SceneWriteCapabilities): boolean {
  if (scene.templateSnapshot && !capabilities.templates) return false;
  const kind = scene.content.kind;
  if (kind === "text" || kind === "color") return capabilities.cards;
  return kind === "image" ? capabilities.images : capabilities.videos;
}

/** The lengths a scene can take: a video scene up to its source span (and the scene cap), a card or image 1–30 seconds. */
export function sceneDurationRange(content: SceneBlock["content"]): { min: number; max: number } {
  return content.kind === "video"
    ? { min: 0.1, max: Math.min(SCENE_BLOCK_MAX_DURATION_SEC, content.sourceEndSec - content.sourceStartSec) }
    : { min: 1, max: 30 };
}

/** Edges closer than this are one edge: anchors are arbitrary floats (a scene inserted at the playhead). */
export const SCENE_EDGE_EPSILON_SEC = 0.001;

/**
 * Where a dragged scene may land. Scene edges are kept exactly as stored, so a drop right after a scene
 * lands on its end (a rounded copy could fall a hair inside it, or leave a sliver of footage); a clip or
 * segment edge within a millisecond of one already listed is the same point.
 */
export function sceneDropBoundaries(sceneEdges: readonly number[], otherEdges: readonly number[]): number[] {
  const kept: number[] = [];
  for (const sec of [...sceneEdges, ...otherEdges]) {
    if (!kept.some((edge) => Math.abs(edge - sec) < SCENE_EDGE_EPSILON_SEC)) kept.push(sec);
  }
  return kept.sort((a, b) => a - b);
}

/**
 * The anchor a scene takes when dropped so it starts at `targetSec` on the timeline as drawn now (with
 * the scene still in place). Anchors after the scene's own place lose its length once it is lifted out.
 * Null when the drop leaves it where it is.
 */
export function sceneMoveAnchor(scene: ScenePlacement, targetSec: number): number | null {
  const endSec = scene.anchorSec + scene.durationSec;
  if (targetSec < scene.anchorSec - SCENE_EDGE_EPSILON_SEC) return targetSec;
  if (targetSec > endSec + SCENE_EDGE_EPSILON_SEC) return Math.max(0, targetSec - scene.durationSec);
  return null;
}

/**
 * The drop point nearest a dragged scene's left edge: one of `boundaries` (clip and segment edges, scene
 * edges) that is not inside another scene, since a scene cannot open in the middle of another one.
 */
export function nearestSceneDropSec(
  boundaries: readonly number[],
  scenes: readonly ScenePlacement[],
  draggedId: string,
  leftEdgeSec: number,
): number | null {
  let best: number | null = null;
  for (const sec of boundaries) {
    if (scenes.some((other) =>
      other.id !== draggedId &&
      sec > other.anchorSec + SCENE_EDGE_EPSILON_SEC &&
      sec < other.anchorSec + other.durationSec - SCENE_EDGE_EPSILON_SEC)) continue;
    if (best === null || Math.abs(sec - leftEdgeSec) < Math.abs(best - leftEdgeSec)) best = sec;
  }
  return best;
}
