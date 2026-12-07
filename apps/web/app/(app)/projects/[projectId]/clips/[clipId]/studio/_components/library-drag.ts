import { applyEditorAction, type EditorDocument, type SceneBlock, MEDIA_OVERLAY_LIMITS, sceneBoundaryAnchorSec, TIMED_EDIT_LIMITS } from "@narriflow/validators";
import { overlayBaseTimeAt, overlayCompositeSpan } from "./media-overlay-clock";
import { addMediaOverlay, type MediaOverlayRefusal } from "./media-overlay-commands";
import { mediaSnapTargets, formatLaneTime } from "./media-lane-model";
import { addMusicTrack, blockAtTime, blockEndSec, MUSIC_MIN_SEC, nearestSnap } from "./music-blocks";
import { baseEditedToComposite, insertedSceneAtCompositeTime } from "./studio-editing-session";
import { type LibraryEntitlements, type LibraryRow, libraryAssetFacts, libraryGate, mainTrackInsertion } from "./tool-panels/library-panel-model";

/**
 * Dragging a "My library" tile onto the timeline (plan §5.4, owner items 6 and 11). The pure half: the session as
 * a small state machine (`stepDrag`), where a pointer would drop (`resolveDropTarget`) and what that drop would do
 * (`previewDrop`, the same commands run on the document and thrown away). The DOM half (`pressLibraryTile`) paints
 * the chip, the lane tints and the ghost imperatively and commits once, synchronously, on release.
 */

// ─── The session ────────────────────────────────────────────────────────────

/** A press becomes a drag after this many pixels, so a click still opens the tile's menu. */
export const DRAG_START_PX = 6;

export type DragPhase = { kind: "idle" } | { kind: "pressed"; pointerId: number; x: number; y: number } | { kind: "dragging"; pointerId: number };

export type DragInput =
  | { type: "down"; pointerId: number; x: number; y: number; pointerType: string; button: number }
  | { type: "move"; pointerId: number; x: number; y: number }
  | { type: "up"; pointerId: number }
  | { type: "cancel" };

/** What a step asks the DOM half to do. `click`: released without moving (the menu opens as usual). */
export type DragEffect = "none" | "start" | "move" | "drop" | "cancel" | "click";

export function stepDrag(phase: DragPhase, input: DragInput): { phase: DragPhase; effect: DragEffect } {
  const idle: DragPhase = { kind: "idle" };
  switch (input.type) {
    case "down":
      // Touch has the menu: it never starts a drag. Only the primary button does.
      if (phase.kind !== "idle" || input.pointerType === "touch" || input.button !== 0) return { phase, effect: "none" };
      return { phase: { kind: "pressed", pointerId: input.pointerId, x: input.x, y: input.y }, effect: "none" };
    case "move":
      if (phase.kind === "idle" || input.pointerId !== phase.pointerId) return { phase, effect: "none" };
      if (phase.kind === "dragging") return { phase, effect: "move" };
      if (Math.hypot(input.x - phase.x, input.y - phase.y) <= DRAG_START_PX) return { phase, effect: "none" };
      return { phase: { kind: "dragging", pointerId: phase.pointerId }, effect: "start" };
    case "up":
      if (phase.kind === "idle" || input.pointerId !== phase.pointerId) return { phase, effect: "none" };
      return { phase: idle, effect: phase.kind === "dragging" ? "drop" : "click" };
    case "cancel":
      return { phase: idle, effect: phase.kind === "dragging" ? "cancel" : "none" };
  }
}

// ─── Where a drop lands ─────────────────────────────────────────────────────

export type TileKind = "visual" | "audio";
export type DropLane = "media" | "music" | "video" | "scenes";

/** A lane's band on screen (client pixels). */
export interface DropBand {
  lane: DropLane;
  top: number;
  height: number;
}

/** The visible timeline strip and its drop lanes, in client pixels. */
export interface DropLanes {
  left: number;
  right: number;
  top: number;
  bottom: number;
  bands: readonly DropBand[];
}

/** The time scale: the client x of composition time 0, pixels per second, the timeline's length, and whether snapping is on. */
export interface DropZoom {
  timeZeroX: number;
  pxPerSec: number;
  durationSec: number;
  snapping: boolean;
}

export type DropTarget =
  | { kind: "overlay"; compositeSec: number; snappedTo: number | null }
  | { kind: "mainTrack" }
  | { kind: "music"; baseSec: number; replaceBlockId: string | null }
  | { kind: "none" };

/** Which lanes take which tile (plan §5.4's table): visual → Media or the main track (Video, Scenes); audio → Music. */
export function laneAccepts(tileKind: TileKind, lane: DropLane): boolean {
  return tileKind === "audio" ? lane === "music" : lane !== "music";
}

export function tileKindOf(row: Pick<LibraryRow, "kind">): TileKind {
  return row.kind === "audio" ? "audio" : "visual";
}

/** The timeline's snap tolerance, as the lanes use it. */
export const DROP_SNAP_PX = 8;
/**
 * Drop lanes sit 4 to 6 px apart: a pointer in such a gap between two drop lanes belongs to the nearer one, so the
 * ghost does not flicker. Any wider gap holds another lane (or the ruler above Video), which takes no drop.
 */
const BAND_GAP_PX = 8;

export interface ResolveInput {
  tileKind: TileKind;
  pointer: { x: number; y: number };
  lanes: DropLanes | null;
  zoom: DropZoom | null;
  document: EditorDocument;
  /** The playhead, on the composition clock. */
  playheadSec: number;
  clipBaseDurationSec: number;
}

function bandAt(lanes: DropLanes, y: number): DropBand | null {
  const bands = [...lanes.bands].sort((a, b) => a.top - b.top);
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index]!;
    const bottom = band.top + band.height;
    if (y >= band.top && y < bottom) return band;
    const next = bands[index + 1];
    // Only the gap between two drop lanes: never above the first (the ruler) or below the last, never across a lane.
    if (next && y >= bottom && y < next.top && next.top - bottom <= BAND_GAP_PX) return y - bottom < next.top - y ? band : next;
  }
  return null;
}

/** The playhead's base time, or null inside an inserted scene, where no base time shows (the lanes' rule). */
function playheadBase(document: EditorDocument, playheadSec: number): number | null {
  return insertedSceneAtCompositeTime(document, playheadSec) ? null : overlayBaseTimeAt(document, playheadSec);
}

/**
 * Where a tile released at `pointer` would land. Outside the strip, over the ruler or any lane but the four, or over
 * a lane that does not take this kind of tile: `none`. Media and Music snap in base time (the lanes' 8 px), and the
 * Music result is in base time, as `addMusicTrack` takes it. The main track takes any x: a drop there appends.
 */
export function resolveDropTarget(input: ResolveInput): DropTarget {
  const { lanes, zoom, pointer, document } = input;
  if (!lanes || !zoom || !(zoom.pxPerSec > 0)) return { kind: "none" };
  if (pointer.x < lanes.left || pointer.x >= lanes.right || pointer.y < lanes.top || pointer.y >= lanes.bottom) return { kind: "none" };
  const band = bandAt(lanes, pointer.y);
  if (!band || !laneAccepts(input.tileKind, band.lane)) return { kind: "none" };
  if (band.lane === "video" || band.lane === "scenes") return { kind: "mainTrack" };

  const compositeSec = Math.min(Math.max(0, zoom.durationSec), Math.max(0, (pointer.x - zoom.timeZeroX) / zoom.pxPerSec));
  const baseSec = overlayBaseTimeAt(document, compositeSec);
  const clip = input.clipBaseDurationSec;
  const playhead = playheadBase(document, input.playheadSec);
  const thresholdSec = DROP_SNAP_PX / zoom.pxPerSec;

  if (band.lane === "media") {
    const snapped = zoom.snapping
      ? nearestSnap(baseSec, { targetsSec: mediaSnapTargets(document.studioEdits.mediaOverlays, "", playhead, clip), thresholdSec })
      : null;
    if (snapped === null) return { kind: "overlay", compositeSec, snappedTo: null };
    // Back on the composition clock; a base time at a scene's anchor shows right after the scene.
    return { kind: "overlay", compositeSec: compositeOf(document, snapped), snappedTo: snapped };
  }

  const blocks = document.studioEdits.music.blocks;
  const at = Math.min(clip, Math.max(0, baseSec));
  // Swap or add is decided where the pointer is, before any snap: a block under the pointer is swapped.
  const under = blocks.length > 0 ? blockAtTime(blocks, at, clip) : null;
  if (under) return { kind: "music", baseSec: at, replaceBlockId: under.id };
  // Empty time: snap to 0, the playhead and block ends, but never onto a block (that would turn the add into a swap).
  const targetsSec = [0, ...(playhead === null ? [] : [playhead]), ...blocks.map((block) => blockEndSec(block, clip))];
  const snapped = zoom.snapping ? nearestSnap(at, { targetsSec, thresholdSec }) : null;
  const landed = snapped !== null && !blockAtTime(blocks, snapped, clip) ? Math.min(clip, Math.max(0, snapped)) : at;
  return { kind: "music", baseSec: landed, replaceBlockId: null };
}

/** A base time on the composition clock (the inverse of `overlayBaseTimeAt` outside scenes). */
function compositeOf(document: EditorDocument, baseSec: number): number {
  return overlayCompositeSpan(document, { startSec: baseSec, endSec: baseSec + 1e-3 })?.startSec ?? baseSec;
}

// ─── What a drop would do ───────────────────────────────────────────────────

const GHOST_ID = "library-drop-ghost";
/** A Scene Block id for the dry run: the document requires a UUID. */
const GHOST_SCENE_ID = "ffffffff-ffff-4fff-bfff-ffffffffffff";

// The dry run parses the whole document, so it runs once per document and scene, not on every pointer move.
let lastDryRun: { document: EditorDocument; scene: SceneBlock; refusal: string | null } | null = null;

/**
 * Why the document would refuse this Scene Block, or null: the same `insertSceneBlock` action the drop runs, on the
 * current document, discarded. The reason names the limit when it can tell which.
 */
function mainTrackDocumentRefusal(document: EditorDocument, scene: SceneBlock): string | null {
  if (lastDryRun && lastDryRun.document === document && sameScene(lastDryRun.scene, scene)) return lastDryRun.refusal;
  const after = applyEditorAction(document, { type: "insertSceneBlock", scene });
  let refusal: string | null = null;
  if (after === document) {
    if (document.sceneBlocks.length >= TIMED_EDIT_LIMITS.sceneBlocks) refusal = `${TIMED_EDIT_LIMITS.sceneBlocks} scenes`;
    else if (new TextEncoder().encode(JSON.stringify({ ...document, sceneBlocks: [...document.sceneBlocks, scene] })).byteLength > TIMED_EDIT_LIMITS.documentBytes) refusal = "Clip too large";
    else refusal = "Can't add";
  }
  lastDryRun = { document, scene, refusal };
  return refusal;
}

function sameScene(a: SceneBlock, b: SceneBlock): boolean {
  return a.anchorSec === b.anchorSec && a.durationSec === b.durationSec && JSON.stringify(a.content) === JSON.stringify(b.content);
}

/** Where the ghost block sits, on the composition clock, and what it says. */
export interface DropGhost {
  lane: "media" | "music" | "video";
  startSec: number;
  endSec: number;
  label: string;
  /** The Music block a drop would swap, tinted instead of a new block. */
  replaceBlockId: string | null;
}

export type DropPreview = { ok: true; ghost: DropGhost } | { ok: false; reason: string | null; ghost: DropGhost | null };

const OVERLAY_REASON: Readonly<Record<MediaOverlayRefusal, string>> = {
  limit: `${MEDIA_OVERLAY_LIMITS.count} overlays`,
  simultaneous: `${MEDIA_OVERLAY_LIMITS.simultaneous} at once`,
  too_short: "Too short",
};
const UPGRADE_REASON = "Needs an upgrade";

export interface PreviewContext {
  clipBaseDurationSec: number;
  entitlements: LibraryEntitlements;
}

/**
 * The drop's outcome before it happens: the same pure commands the drop calls, on the current document, discarded.
 * A refusal keeps a ghost where the block would have gone, in the danger tone, with the reason.
 */
export function previewDrop(target: DropTarget, tile: LibraryRow, document: EditorDocument, context: PreviewContext): DropPreview {
  if (target.kind === "none") return { ok: false, reason: null, ghost: null };
  const clip = context.clipBaseDurationSec;

  if (target.kind === "mainTrack") {
    const gate = libraryGate("main-track", tile, context.entitlements);
    const insertion = mainTrackInsertion(document, libraryAssetFacts(tile), GHOST_SCENE_ID);
    // Always at the clip end, whatever the pointer's x, with the length the scene will get (1 s when there is no room).
    const at = insertion.kind === "insert" ? insertion.scene.anchorSec : sceneBoundaryAnchorSec(document, "end");
    const length = insertion.kind === "insert" ? insertion.scene.durationSec : 1;
    const ghost = (label: string): DropGhost => ({ lane: "video", startSec: at, endSec: at + length, label, replaceBlockId: null });
    if (gate.kind !== "open") return { ok: false, reason: UPGRADE_REASON, ghost: ghost(UPGRADE_REASON) };
    if (insertion.kind === "no-room") return { ok: false, reason: "No room", ghost: ghost("No room") };
    // The 2:00 room is not the only rule: the document's own checks (64 scenes, its encoded size) decide too.
    const refusal = mainTrackDocumentRefusal(document, insertion.scene);
    if (refusal) return { ok: false, reason: refusal, ghost: ghost(refusal) };
    return { ok: true, ghost: ghost("Add to end") };
  }

  if (target.kind === "overlay") {
    const facts = libraryAssetFacts(tile);
    const input = { asset: facts, atBaseSec: overlayBaseTimeAt(document, target.compositeSec), clipBaseDurationSec: clip, newId: GHOST_ID };
    const result = addMediaOverlay(document.studioEdits, input);
    if (!("refused" in result)) {
      const added = result.edits.mediaOverlays.at(-1);
      const span = added && overlayCompositeSpan(document, added);
      if (span) return { ok: true, ghost: { lane: "media", startSec: span.startSec, endSec: span.endSec, label: formatLaneTime(span.startSec), replaceBlockId: null } };
    }
    const reason = "refused" in result ? OVERLAY_REASON[result.refused] : OVERLAY_REASON.too_short;
    // Where it would have gone with no other overlay in the way; a file too short for any overlay gets the minimum.
    const alone = addMediaOverlay({ ...document.studioEdits, mediaOverlays: [] }, input);
    const start = Math.min(Math.max(0, input.atBaseSec), Math.max(0, clip - MEDIA_OVERLAY_LIMITS.minDurationSec));
    const range = "refused" in alone ? { startSec: start, endSec: start + MEDIA_OVERLAY_LIMITS.minDurationSec } : alone.edits.mediaOverlays[0]!;
    const span = overlayCompositeSpan(document, range) ?? range;
    return { ok: false, reason, ghost: { lane: "media", startSec: span.startSec, endSec: span.endSec, label: reason, replaceBlockId: null } };
  }

  const blocks = document.studioEdits.music.blocks;
  const result = addMusicTrack(blocks, { assetId: tile.id, url: null, title: tile.title }, target.baseSec, clip, GHOST_ID);
  if (result.kind === "no-room" || result.kind === "limit") {
    const reason = result.kind === "no-room" ? "No room here" : "Lane full";
    // Drawn with the Music lane's own conversion (music-lane.tsx), so the ghost sits where a block would.
    const startSec = baseEditedToComposite(document, target.baseSec);
    const endSec = baseEditedToComposite(document, Math.min(clip, target.baseSec + MUSIC_MIN_SEC));
    return { ok: false, reason, ghost: { lane: "music", startSec, endSec, label: reason, replaceBlockId: null } };
  }
  const block = result.blocks.find((candidate) => candidate.id === result.blockId)!;
  // The Music lane draws a block from baseEditedToComposite of both ends (a scene anchored at its end is inside it).
  const startSec = baseEditedToComposite(document, block.startSec);
  return {
    ok: true,
    ghost: {
      lane: "music",
      startSec,
      endSec: baseEditedToComposite(document, blockEndSec(block, clip)),
      label: result.kind === "replaced" ? "Replace" : formatLaneTime(startSec),
      replaceBlockId: result.kind === "replaced" ? result.blockId : null,
    },
  };
}

// ─── The DOM half ───────────────────────────────────────────────────────────

/** What the timeline paints for a drag: which lanes take the tile, the one under the pointer, and the ghost. */
export interface DropView {
  tileKind: TileKind;
  /** The lane under the pointer when it takes the tile. */
  active: DropLane | null;
  ghost: DropGhost | null;
  ok: boolean;
}

/** The timeline as a drop surface (registered by the timeline while it is mounted). */
export interface LibraryDropSurface {
  /** The visible strip, its lanes and its time scale now; null while the timeline is hidden. */
  measure: () => { lanes: DropLanes; zoom: DropZoom } | null;
  getDocument: () => EditorDocument;
  playheadSec: () => number;
  clipBaseDurationSec: () => number;
  paint: (view: DropView | null) => void;
  /** Scrolls the strip by `dx` pixels. */
  scrollBy: (dx: number) => void;
  /** Scrolls so `compositeSec` is in view. */
  reveal: (compositeSec: number) => void;
  /** Says a result politely to assistive technology. */
  announce: (message: string) => void;
}

/** The chip that follows the pointer (registered by the panel). */
export interface LibraryDragChip {
  show: (tile: LibraryRow, x: number, y: number) => void;
  move: (x: number, y: number, allowed: boolean) => void;
  /** Ends the drag: back to `home` (a refused or cancelled drag), or simply gone after a drop. */
  hide: (home: DOMRect | null) => void;
}

// One Studio per page: a tile drag and the timeline meet here.
let surface: LibraryDropSurface | null = null;
let chip: LibraryDragChip | null = null;
let draggingKind: TileKind | null = null;
let cancelActive: (() => void) | null = null;
const listeners = new Set<() => void>();

function setDraggingKind(kind: TileKind | null) {
  if (draggingKind === kind) return;
  draggingKind = kind;
  for (const listener of listeners) listener();
}

/** The kind of tile being dragged, for the timeline's drop row (changes only when a drag starts or ends). */
export function libraryDragKind(): TileKind | null {
  return draggingKind;
}

export function subscribeLibraryDrag(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The timeline registers while mounted. A surface that goes away (another clip, the Studio closing) ends any drag. */
export function registerLibraryDropSurface(next: LibraryDropSurface): () => void {
  if (surface !== next) cancelLibraryDrag();
  surface = next;
  return () => {
    if (surface !== next) return;
    cancelLibraryDrag();
    surface = null;
    lastDryRun = null;
  };
}

export function registerLibraryDragChip(next: LibraryDragChip): () => void {
  chip = next;
  return () => {
    if (chip === next) chip = null;
  };
}

/** Ends a drag in progress with nothing changed. */
export function cancelLibraryDrag(): void {
  cancelActive?.();
}

export interface TileDragOptions {
  tile: LibraryRow;
  /** Called once, when the press becomes a drag: false (read-only, or the gate opened a prompt) starts nothing. */
  begin: () => boolean;
  preview: (target: DropTarget, document: EditorDocument, clipBaseDurationSec: number) => DropPreview;
  /** Commits the drop, synchronously. Returns what to announce, or null when nothing was added. */
  drop: (target: DropTarget) => string | null;
}

/** Near the strip's left or right edge the timeline scrolls, faster the nearer the pointer. */
const EDGE_PX = 48;
const EDGE_MAX_SPEED_PX = 18;
/** Resting on the main track this long scrolls the clip end into view. */
export const MAIN_TRACK_REVEAL_MS = 400;

/** The auto-scroll speed for a pointer at `x` over the strip, in pixels per frame (0 away from the edges). */
export function edgeScrollSpeed(x: number, lanes: Pick<DropLanes, "left" | "right">): number {
  const fromLeft = x - lanes.left;
  const fromRight = lanes.right - x;
  if (fromLeft < EDGE_PX && fromLeft >= -EDGE_PX) return -Math.ceil(EDGE_MAX_SPEED_PX * (1 - Math.max(0, fromLeft) / EDGE_PX));
  if (fromRight < EDGE_PX && fromRight >= -EDGE_PX) return Math.ceil(EDGE_MAX_SPEED_PX * (1 - Math.max(0, fromRight) / EDGE_PX));
  return 0;
}

const CURSOR_STYLE_ID = "library-drag-cursor";

function setCursor(cursor: string | null) {
  const existing = document.getElementById(CURSOR_STYLE_ID);
  if (cursor === null) {
    existing?.remove();
    return;
  }
  const style = existing ?? Object.assign(document.createElement("style"), { id: CURSOR_STYLE_ID });
  // A universal selector restyles every element, so a move that keeps the cursor writes nothing.
  const rule = `*{cursor:${cursor} !important}`;
  if (style.textContent !== rule) style.textContent = rule;
  if (!existing) document.head.append(style);
}

/**
 * Starts a press on a library tile. Nothing happens until the pointer moves more than 6 px; then the tile dims, the
 * chip follows the pointer and the timeline paints where the drop would land, all by direct DOM writes. Release
 * commits once (no `await` between the release and the command); Escape, a lost window focus, a cancelled pointer,
 * a release with no button (outside the window) or the timeline going away end it with nothing changed.
 */
export function pressLibraryTile(event: PointerEvent, element: HTMLElement, options: TileDragOptions): void {
  if (cancelActive) return;
  let phase = stepDrag({ kind: "idle" }, { type: "down", pointerId: event.pointerId, x: event.clientX, y: event.clientY, pointerType: event.pointerType, button: event.button }).phase;
  if (phase.kind !== "pressed") return;

  const tileKind = tileKindOf(options.tile);
  let last = { x: event.clientX, y: event.clientY };
  let target: DropTarget = { kind: "none" };
  let frame: number | null = null;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  // The press became a drag the gate refused (it opened a prompt): wait for the release only to swallow its click.
  let refused = false;
  const previousOpacity = element.style.opacity;

  const suppressClick = () => {
    // The click that follows this release must not open the tile's menu (zag skips a prevented click).
    const swallow = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
  };

  const stopReveal = () => {
    if (revealTimer !== null) clearTimeout(revealTimer);
    revealTimer = null;
  };

  const update = () => {
    const current = surface;
    const measured = current?.measure() ?? null;
    const document = current?.getDocument();
    const before = target.kind;
    target = current && document
      ? resolveDropTarget({
          tileKind,
          pointer: last,
          lanes: measured?.lanes ?? null,
          zoom: measured?.zoom ?? null,
          document,
          playheadSec: current.playheadSec(),
          clipBaseDurationSec: current.clipBaseDurationSec(),
        })
      : { kind: "none" };
    const preview = current && document && target.kind !== "none" ? options.preview(target, document, current.clipBaseDurationSec()) : null;
    const active = target.kind === "none" ? null : target.kind === "overlay" ? "media" : target.kind === "music" ? "music" : (measured && bandAt(measured.lanes, last.y)?.lane) || "video";
    current?.paint({ tileKind, active, ghost: preview?.ghost ?? null, ok: preview?.ok ?? false });
    chip?.move(last.x, last.y, target.kind !== "none");
    setCursor(target.kind === "none" ? "not-allowed" : preview?.ok ? "copy" : "no-drop");

    if (target.kind === "mainTrack" && before !== "mainTrack") {
      stopReveal();
      revealTimer = setTimeout(() => {
        revealTimer = null;
        if (target.kind !== "mainTrack" || !surface) return;
        const ghost = options.preview(target, surface.getDocument(), surface.clipBaseDurationSec()).ghost;
        if (ghost) surface.reveal(ghost.endSec);
        update();
      }, MAIN_TRACK_REVEAL_MS);
    } else if (target.kind !== "mainTrack") {
      stopReveal();
    }

    const speed = measured && last.y >= measured.lanes.top && last.y < measured.lanes.bottom ? edgeScrollSpeed(last.x, measured.lanes) : 0;
    if (speed !== 0 && frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null;
        if (phase.kind !== "dragging" || !surface) return;
        const measuredNow = surface.measure();
        const speedNow = measuredNow ? edgeScrollSpeed(last.x, measuredNow.lanes) : 0;
        if (speedNow === 0) return;
        surface.scrollBy(speedNow);
        update();
      });
    }
  };

  const teardown = () => {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onCancel);
    element.removeEventListener("lostpointercapture", onLost);
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    stopReveal();
    cancelActive = null;
  };

  /** Puts everything the drag painted back. `home`: the chip returns to the tile. */
  const unpaint = (returning: boolean) => {
    element.style.opacity = previousOpacity;
    surface?.paint(null);
    chip?.hide(returning ? element.getBoundingClientRect() : null);
    setCursor(null);
    setDraggingKind(null);
  };

  const finish = (effect: DragEffect) => {
    const wasDragging = phase.kind === "dragging";
    phase = { kind: "idle" };
    teardown();
    if (!wasDragging) return;
    try {
      element.releasePointerCapture?.(event.pointerId);
    } catch {
      // Already released.
    }
    suppressClick();
    if (effect !== "drop" || target.kind === "none") {
      unpaint(true);
      return;
    }
    const dropped = target;
    let message: string | null = null;
    try {
      message = options.drop(dropped);
    } finally {
      unpaint(message === null);
    }
    if (message) surface?.announce(message);
  };

  function onMove(move: PointerEvent) {
    if (move.pointerId !== event.pointerId) return;
    // No button held: the release happened where we could not see it (outside the window). Whether the press was
    // still waiting, dragging or refused, it ends here, so no listener is left to swallow the next click.
    if (move.buttons === 0) {
      refused = false;
      onCancel();
      return;
    }
    const step = stepDrag(phase, { type: "move", pointerId: move.pointerId, x: move.clientX, y: move.clientY });
    phase = step.phase;
    last = { x: move.clientX, y: move.clientY };
    if (step.effect === "start") {
      if (!options.begin()) {
        phase = { kind: "idle" };
        refused = true;
        return;
      }
      try {
        element.setPointerCapture?.(event.pointerId);
      } catch {
        // The window listeners still see the drag.
      }
      element.style.opacity = "0.45";
      chip?.show(options.tile, last.x, last.y);
      setDraggingKind(tileKind);
    }
    if (phase.kind === "dragging") {
      move.preventDefault();
      update();
    }
  }

  function onUp(up: PointerEvent) {
    if (up.pointerId !== event.pointerId) return;
    if (refused) {
      teardown();
      suppressClick();
      return;
    }
    if (phase.kind === "dragging") {
      last = { x: up.clientX, y: up.clientY };
      update();
    }
    const step = stepDrag(phase, { type: "up", pointerId: up.pointerId });
    if (step.effect === "click") {
      phase = step.phase;
      teardown();
      return;
    }
    finish(step.effect);
  }

  function onCancel() {
    if (phase.kind === "dragging") finish("cancel");
    else {
      phase = { kind: "idle" };
      teardown();
    }
  }

  function onLost() {
    // Capture lost without a release (the element went away, the browser took the pointer): nothing is dropped.
    if (phase.kind === "dragging") finish("cancel");
  }

  function onKey(key: KeyboardEvent) {
    if (key.key !== "Escape" || phase.kind !== "dragging") return;
    key.preventDefault();
    key.stopPropagation();
    finish("cancel");
  }

  cancelActive = onCancel;
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onCancel);
  element.addEventListener("lostpointercapture", onLost);
}
