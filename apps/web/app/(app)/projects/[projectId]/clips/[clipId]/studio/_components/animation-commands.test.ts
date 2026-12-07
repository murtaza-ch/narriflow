import { describe, expect, test } from "bun:test";
import {
  type AnimationBlock,
  DEFAULT_CAPTION_PRESET,
  defaultStudioAnimations,
  editorDocumentSchema,
  PICTURE_EFFECT_LIMITS,
  type StudioAnimations,
  studioAnimationsSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import {
  autoZoomBrollRanges,
  CUSTOM_ANIMATION_ORDER,
  insertAnimationBlock,
  moveAnimationBlock,
  removeAnimationBlock,
  resizeAnimationBlock,
  retypeAnimationBlock,
  setAnimationBlockRange,
  setAutoZoomStyle,
  styleChangeRetypes,
  turnAutoZoomOff,
  turnAutoZoomOn,
} from "./animation-commands";
import { compositeToBaseEdited } from "./studio-editing-session";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const block = (n: number, startSec: number, endSec: number, extra: Partial<AnimationBlock> = {}): AnimationBlock => ({
  id: uuid(n),
  type: "zoom-in",
  startSec,
  endSec,
  auto: false,
  ...extra,
});
const auto = (n: number, startSec: number, endSec: number, type: AnimationBlock["type"] = "slow-push") => block(n, startSec, endSec, { auto: true, type });

/** Every output the Studio can write has to be a document the schema accepts. */
const valid = (blocks: readonly AnimationBlock[], extra: Partial<StudioAnimations> = {}) =>
  studioAnimationsSchema.safeParse({ ...defaultStudioAnimations(), blocks, ...extra }).success;

const CLIP = 30;
const span = (blocks: readonly AnimationBlock[]) => blocks.map((b) => [b.startSec, b.endSec]);

describe("custom animation tiles", () => {
  test("the six custom animations, in OpusClip's order, without Auto zoom's two styles", () => {
    expect(CUSTOM_ANIMATION_ORDER).toEqual(["cross-fade", "cross-zoom", "zoom-in", "zoom-out", "fade-in", "fade-out"]);
  });
});

describe("insert at the playhead", () => {
  const run = (blocks: AnimationBlock[], playheadSec: number, clipDurationSec = CLIP) =>
    insertAnimationBlock({ blocks, type: "cross-fade", playheadSec, clipDurationSec, newId: uuid(99) });

  test("a manual block of one second at the playhead, and the first block of an empty clip", () => {
    const result = run([], 4.2);
    if (!result.ok) throw new Error("expected a block");
    expect(result.block).toEqual({ id: uuid(99), type: "cross-fade", startSec: 4.2, endSec: 5.2, auto: false });
    expect(result.blocks).toEqual([result.block]);
    expect(valid(result.blocks)).toBe(true);
  });

  test("it lands between the neighbours in time order and takes the free space when under a second", () => {
    const before = [block(1, 0, 2), block(2, 5.5, 8)];
    const result = run(before, 5);
    if (!result.ok) throw new Error("expected a block");
    expect(span(result.blocks)).toEqual([[0, 2], [5, 5.5], [5.5, 8]]);
    expect(result.block.endSec).toBe(5.5);
    expect(valid(result.blocks)).toBe(true);
  });

  test("with the playhead inside a block it goes in the free space right after that block", () => {
    const result = run([block(1, 4, 6), block(2, 7.3, 9)], 5);
    if (!result.ok) throw new Error("expected a block");
    expect(result.block).toMatchObject({ startSec: 6, endSec: 7 });
    expect(span(result.blocks)).toEqual([[4, 6], [6, 7], [7.3, 9]]);
    expect(valid(result.blocks)).toBe(true);
  });

  test("a block's start belongs to it and its end to the space after it", () => {
    const blocks = [block(1, 4, 6)];
    expect(run(blocks, 4)).toMatchObject({ ok: true, block: { startSec: 6 } });
    expect(run(blocks, 6)).toMatchObject({ ok: true, block: { startSec: 6 } });
  });

  test("less than 0.2 s of free space writes nothing", () => {
    expect(run([block(1, 4, 6), block(2, 6.1, 9)], 5)).toEqual({ ok: false, reason: "no-room" });
    expect(run([block(1, 4, 6), block(2, 6.15, 9)], 4.5)).toEqual({ ok: false, reason: "no-room" });
    expect(run([], CLIP - 0.1)).toEqual({ ok: false, reason: "no-room" });
    expect(run([], CLIP)).toEqual({ ok: false, reason: "no-room" });
    // Exactly the minimum still fits.
    expect(run([block(1, 4, 6), block(2, 6.2, 9)], 5)).toMatchObject({ ok: true, block: { startSec: 6, endSec: 6.2 } });
  });

  test("a clip already at 40 blocks takes no more", () => {
    const full = Array.from({ length: PICTURE_EFFECT_LIMITS.animationBlocks }, (_, index) => block(index + 1, index * 0.7, index * 0.7 + 0.5));
    expect(valid(full)).toBe(true);
    expect(run(full, 29)).toEqual({ ok: false, reason: "limit" });
  });

  test("the playhead past the clip end or before its start stays inside the clip", () => {
    expect(run([], -3)).toMatchObject({ ok: true, block: { startSec: 0, endSec: 1 } });
    expect(run([], 100)).toEqual({ ok: false, reason: "no-room" });
  });
});

describe("the playhead across an inserted Scene Block", () => {
  // A 2 s intro scene at 0 and a 2 s scene at base 8: composition 0..2 is the intro, 8.5..10.5 hides base 5.5's later footage.
  const document = editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
    sceneBlocks: [
      { id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 0, durationSec: 2, content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
      { id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 8, durationSec: 2, content: { kind: "color", color: "#1D4ED8" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
    ],
  });
  const insertAtComposition = (compositionSec: number) =>
    insertAnimationBlock({ blocks: [], type: "zoom-out", playheadSec: compositeToBaseEdited(document, compositionSec), clipDurationSec: 30, newId: uuid(1) });

  test("on the footage the block starts at the base time; inside a scene it starts at the scene's anchor", () => {
    expect(insertAtComposition(5)).toMatchObject({ ok: true, block: { startSec: 3 } });
    // Composition 1 is inside the intro (anchor 0); 8.5 is inside the second scene (base anchor 6).
    expect(insertAtComposition(1)).toMatchObject({ ok: true, block: { startSec: 0 } });
    expect(insertAtComposition(8.5)).toMatchObject({ ok: true, block: { startSec: 6 } });
    expect(insertAtComposition(12)).toMatchObject({ ok: true, block: { startSec: 8 } });
  });
});

describe("move into the nearest fitting gap", () => {
  const blocks = [block(1, 2, 4), block(2, 6, 8), block(3, 12, 13)];
  const at = (id: number, desiredStartSec: number, pointerSec: number, list = blocks, duration = CLIP) =>
    moveAnimationBlock(list, uuid(id), desiredStartSec, pointerSec, duration);

  test("a drop inside a gap follows the drag, whole inside the gap", () => {
    expect(at(2, 9, 9.5)).toEqual({ startSec: 9, endSec: 11 });
    // Dragged against the next block: it lands flush against it.
    expect(at(2, 11.4, 12.2)).toEqual({ startSec: 10, endSec: 12 });
  });

  test("a block dragged across a neighbour lands in the gap on its far side", () => {
    // Block 1 (2..4) dragged right over block 2 (6..8): the pointer past block 2's middle picks the gap after it.
    const pair = [block(1, 2, 4), block(2, 4, 6)];
    expect(at(1, 4.8, 5.4, pair)).toEqual({ startSec: 6, endSec: 8 });
    // Before the middle it stays where it can: the gap it came from.
    expect(at(1, 3.6, 4.4, pair)).toEqual({ startSec: 2, endSec: 4 });
    // And a block dragged left across its neighbour lands before it.
    expect(at(2, 1.5, 3, pair)).toEqual({ startSec: 0, endSec: 2 });
    expect(valid(setAnimationBlockRange(pair, uuid(2), at(2, 1.5, 3, pair)!))).toBe(true);
  });

  test("dragging across keeps the list sorted", () => {
    const pair = [block(1, 1, 2), block(2, 2, 3)];
    const landed = at(2, 0.2, 0.5, pair)!;
    const next = setAnimationBlockRange(pair, uuid(2), landed);
    expect(next.map((b) => b.id)).toEqual([uuid(2), uuid(1)]);
    expect(valid(next)).toBe(true);
  });

  test("no gap that fits snaps back", () => {
    // A block that outgrew the clip (the clip was trimmed under it) has no gap it fits, so it keeps its place.
    expect(at(1, 0, 0, [block(1, 1, 4)], 2)).toEqual({ startSec: 1, endSec: 4 });
  });

  test("a gap shorter than the block is skipped", () => {
    // The 0.5 s gap between blocks 2 and 3 is nearest the pointer but cannot hold the 2 s block 1.
    const list = [block(2, 0, 2), block(3, 2.5, 4), block(1, 6, 8)];
    expect(at(1, 2.1, 2.2, list)).toEqual({ startSec: 4, endSec: 6 });
  });

  test("a block stays inside the clip, and the drop is on the millisecond grid", () => {
    expect(at(3, 40, 40)).toEqual({ startSec: 29, endSec: 30 });
    expect(at(3, -10, 0)).toEqual({ startSec: 0, endSec: 1 });
    expect(at(2, 9.00049, 9.5)).toEqual({ startSec: 9, endSec: 11 });
  });

  test("a move writes the same range for the same drop, and the unknown id is null", () => {
    expect(setAnimationBlockRange(blocks, uuid(2), { startSec: 6, endSec: 8 })).toBe(blocks);
    expect(at(77, 1, 1)).toBeNull();
  });

  test("a move keeps id, type and auto, which the save gate treats as free", () => {
    const list = [auto(1, 2, 4, "punch-in"), block(2, 8, 9)];
    const moved = setAnimationBlockRange(list, uuid(1), at(1, 5, 5, list)!);
    expect(moved[0]).toEqual({ id: uuid(1), type: "punch-in", startSec: 5, endSec: 7, auto: true });
  });
});

describe("resize", () => {
  const blocks = [block(1, 2, 4), block(2, 6, 8)];
  const edge = (id: number, side: "start" | "end", sec: number) => resizeAnimationBlock(blocks, uuid(id), side, sec, CLIP);

  test("an edge follows the pointer", () => {
    expect(edge(1, "end", 5)).toEqual({ startSec: 2, endSec: 5 });
    expect(edge(2, "start", 5)).toEqual({ startSec: 5, endSec: 8 });
  });

  test("it clamps to the neighbours", () => {
    expect(edge(1, "end", 9)).toEqual({ startSec: 2, endSec: 6 });
    expect(edge(2, "start", 1)).toEqual({ startSec: 4, endSec: 8 });
  });

  test("it clamps to the clip edges", () => {
    expect(edge(1, "start", -4)).toEqual({ startSec: 0, endSec: 4 });
    expect(edge(2, "end", 99)).toEqual({ startSec: 6, endSec: 30 });
  });

  test("it keeps at least 0.2 s", () => {
    expect(edge(1, "end", 1)).toEqual({ startSec: 2, endSec: 2.2 });
    expect(edge(2, "start", 10)).toEqual({ startSec: 7.8, endSec: 8 });
  });

  test("a resize keeps the list valid", () => {
    for (const [id, side, sec] of [[1, "end", 99], [2, "start", -9], [1, "start", 3.95], [2, "end", 6.1]] as const) {
      const next = setAnimationBlockRange(blocks, uuid(id), edge(id, side, sec)!);
      expect(valid(next)).toBe(true);
    }
  });
});

describe("remove and retype one block", () => {
  test("remove drops that block only, and the same list when it is not there", () => {
    const blocks = [block(1, 0, 1), block(2, 2, 3)];
    expect(removeAnimationBlock(blocks, uuid(1)).map((b) => b.id)).toEqual([uuid(2)]);
    expect(removeAnimationBlock(blocks, uuid(9))).toBe(blocks);
  });

  test("retype changes the type only and leaves auto as it was", () => {
    const blocks = [auto(1, 0, 2, "slow-push")];
    expect(retypeAnimationBlock(blocks, uuid(1), "punch-in")).toEqual([{ id: uuid(1), type: "punch-in", startSec: 0, endSec: 2, auto: true }]);
    expect(retypeAnimationBlock(blocks, uuid(1), "slow-push")).toBe(blocks);
  });
});

describe("Auto zoom", () => {
  const off: StudioAnimations = { autoZoom: { enabled: false, style: "slow-push" }, blocks: [] };

  test("turning it on merges the planned blocks with the manual ones, sorted", () => {
    const animations: StudioAnimations = { ...off, blocks: [block(1, 10, 11), block(2, 20, 21)] };
    const result = turnAutoZoomOn(animations, [auto(3, 4, 6), auto(4, 14, 16)]);
    expect(result.autoZoom).toEqual({ enabled: true, style: "slow-push" });
    expect(result.blocks.map((b) => b.id)).toEqual([uuid(3), uuid(1), uuid(4), uuid(2)]);
    expect(valid(result.blocks, { autoZoom: result.autoZoom })).toBe(true);
  });

  test("leftover auto blocks are replaced, not kept beside the new ones", () => {
    const animations: StudioAnimations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [auto(1, 4, 6), block(2, 10, 11)] };
    const result = turnAutoZoomOn(animations, [auto(3, 15, 17)]);
    expect(result.blocks.map((b) => b.id)).toEqual([uuid(2), uuid(3)]);
  });

  test("with nothing planned it is still on, holding only the manual blocks", () => {
    const animations: StudioAnimations = { ...off, blocks: [block(1, 10, 11)] };
    const result = turnAutoZoomOn(animations, []);
    expect(result.autoZoom.enabled).toBe(true);
    expect(result.blocks).toEqual(animations.blocks);
    expect(turnAutoZoomOn({ autoZoom: { enabled: true, style: "slow-push" }, blocks: [] }, [])).toEqual({ autoZoom: { enabled: true, style: "slow-push" }, blocks: [] });
  });

  test("changing the style while on retypes every auto block, and no manual one", () => {
    const animations: StudioAnimations = { autoZoom: { enabled: true, style: "slow-push" }, blocks: [auto(1, 1, 3), block(2, 5, 6, { type: "slow-push" }), auto(3, 8, 10)] };
    expect(styleChangeRetypes(animations, "punch-in")).toBe(true);
    const result = setAutoZoomStyle(animations, "punch-in");
    expect(result.autoZoom.style).toBe("punch-in");
    expect(result.blocks.map((b) => b.type)).toEqual(["punch-in", "slow-push", "punch-in"]);
    expect(result.blocks.map((b) => b.id)).toEqual(animations.blocks.map((b) => b.id));
    expect(valid(result.blocks)).toBe(true);
  });

  test("while off, a style change only stores the style", () => {
    const animations: StudioAnimations = { ...off, blocks: [auto(1, 1, 3)] };
    expect(styleChangeRetypes(animations, "punch-in")).toBe(false);
    const result = setAutoZoomStyle(animations, "punch-in");
    expect(result.autoZoom).toEqual({ enabled: false, style: "punch-in" });
    expect(result.blocks).toBe(animations.blocks);
    expect(setAutoZoomStyle(animations, "slow-push")).toBe(animations);
  });

  test("turning it off removes the auto blocks and keeps the manual ones", () => {
    const animations: StudioAnimations = { autoZoom: { enabled: true, style: "punch-in" }, blocks: [auto(1, 1, 3, "punch-in"), block(2, 5, 6), auto(3, 8, 10, "punch-in")] };
    const result = turnAutoZoomOff(animations);
    expect(result).toEqual({ autoZoom: { enabled: false, style: "punch-in" }, blocks: [animations.blocks[1]!] });
    expect(valid(result.blocks)).toBe(true);
    // On with no auto blocks left (the export lock cleared them): off still works.
    expect(turnAutoZoomOff({ autoZoom: { enabled: true, style: "punch-in" }, blocks: [] }).autoZoom.enabled).toBe(false);
    expect(turnAutoZoomOff(off)).toBe(off);
  });

  test("B-roll ranges: visual placements win over the manual window, and neither means none", () => {
    expect(autoZoomBrollRanges({ visualBroll: [{ startSec: 1, endSec: 2 }], manualWindow: { startSec: 5, endSec: 8 } })).toEqual([{ startSec: 1, endSec: 2 }]);
    expect(autoZoomBrollRanges({ visualBroll: [], manualWindow: { startSec: 5, endSec: 8 } })).toEqual([{ startSec: 5, endSec: 8 }]);
    expect(autoZoomBrollRanges({ visualBroll: [], manualWindow: null })).toEqual([]);
  });
});
