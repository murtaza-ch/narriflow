import { expect, test } from "bun:test";
import { canWriteSceneBlock, nearestSceneDropSec, sceneDropBoundaries, sceneDurationRange, sceneMoveAnchor } from "./timeline-scene-edits";

const scene = { id: "a", anchorSec: 10, durationSec: 4 };

test("a scene dropped before its place keeps the target as its anchor", () => {
  expect(sceneMoveAnchor(scene, 2)).toBe(2);
  expect(sceneMoveAnchor(scene, 0)).toBe(0);
});

test("a scene dropped after its place loses its own length from the target", () => {
  // Dropped at the 20 s mark as drawn: lifted out, that point is at 16 s.
  expect(sceneMoveAnchor(scene, 20)).toBe(16);
});

test("a drop on or inside its own place is no move", () => {
  for (const target of [10, 12, 14]) expect(sceneMoveAnchor(scene, target)).toBeNull();
});

test("the nearest drop point skips points inside other scenes", () => {
  const scenes = [scene, { id: "b", anchorSec: 20, durationSec: 5 }];
  const boundaries = [0, 5, 10, 14, 20, 22, 25, 30];
  expect(nearestSceneDropSec(boundaries, scenes, "a", 4)).toBe(5);
  // 22 s is inside scene b, so a drag near it lands on b's start or end.
  expect(nearestSceneDropSec(boundaries, scenes, "a", 21.9)).toBe(20);
  // The dragged scene's own inside does not block its points.
  expect(nearestSceneDropSec([12], scenes, "a", 12)).toBe(12);
  expect(nearestSceneDropSec([], scenes, "a", 12)).toBeNull();
});

test("scene lengths and write rights follow the scene's kind", () => {
  const caps = { cards: true, images: false, videos: true, templates: false };
  const text = { kind: "text" } as never;
  expect(canWriteSceneBlock({ content: text, templateSnapshot: null } as never, caps)).toBe(true);
  expect(canWriteSceneBlock({ content: text, templateSnapshot: {} } as never, caps)).toBe(false);
  expect(canWriteSceneBlock({ content: { kind: "image" }, templateSnapshot: null } as never, caps)).toBe(false);
  expect(sceneDurationRange({ kind: "video", sourceStartSec: 2, sourceEndSec: 9 } as never)).toEqual({ min: 0.1, max: 7 });
  expect(sceneDurationRange({ kind: "color" } as never)).toEqual({ min: 1, max: 30 });
});

test("a scene can land right after another whose edges are arbitrary floats", () => {
  const a = { id: "a", anchorSec: 7.3334567, durationSec: 3 };
  const b = { id: "b", anchorSec: 20, durationSec: 2 };
  // A segment edge a hair from A's end is the same point; A's exact end is kept.
  const boundaries = sceneDropBoundaries([a.anchorSec, a.anchorSec + a.durationSec, 20, 22], [0, 10.3333, 15, 30]);
  expect(boundaries).toEqual([0, 7.3334567, 10.3334567, 15, 20, 22, 30]);
  expect(nearestSceneDropSec(boundaries, [a, b], "b", 10.4)).toBe(10.3334567);
  // Float sums: 1.1 + 2.2 is 3.3000000000000003, and 3.3 is still A's end, not inside it.
  const c = { id: "c", anchorSec: 1.1, durationSec: 2.2 };
  expect(nearestSceneDropSec([3.3], [c, b], "b", 3.3)).toBe(3.3);
  expect(sceneMoveAnchor(c, 3.3)).toBeNull();
});
