"use client";

/**
 * The Media Overlay commands of the open clip (plan §5.4), shared by the preview, canvas, lane, panel and
 * drop. Adding never waits on a request (Sol R2-16): it converts the clock, registers the tile's file
 * with no URL, writes the overlay and selects it, all in one synchronous call. The shell's resolver
 * (`createMediaAccessResolver`) fetches the URL afterwards and writes only the file registry, so a late
 * answer cannot add, move or re-add anything. A continuous gesture writes with a coalesce key and ends
 * it with `endCoalesce()`; everything else is one undo step per call.
 */

import { useMemo, useRef } from "react";
import { visualMediaKind } from "@narriflow/composition-plan";
import { ASSET_LIBRARY_ACCESS_URL_SECONDS, type EditorDocument, type StudioEdits, type StudioMediaOverlay } from "@narriflow/validators";
import type { IntentReceipt } from "./studio-editing-session";
import { type StudioVisualAsset, useStudio } from "./studio-shell";
import { overlayBaseTimeAt } from "./media-overlay-clock";
import {
  type AssetFacts,
  type MediaOverlayEdge,
  type MediaOverlayRefusal,
  addMediaOverlay,
  cropMediaOverlay,
  moveMediaOverlay,
  nudgeMediaOverlay,
  removeMediaOverlays,
  retimeMediaOverlay,
  rotateMediaOverlay,
  scaleMediaOverlay,
} from "./media-overlay-commands";

// ─── The file registry ───────────────────────────────────────────────────────

/** The registry row for a file added from a library tile: the fields a bootstrap overlay row carries, with no URL yet. */
export function libraryVisualAsset(asset: AssetFacts): StudioVisualAsset {
  return {
    id: asset.id,
    title: asset.title,
    kind: asset.mediaKind === "video" ? "video" : "image",
    contentType: asset.contentType,
    width: asset.width,
    height: asset.height,
    durationSec: asset.durationSec,
    fingerprint: asset.fingerprint,
    accessUrl: null,
    thumbnailUrl: asset.thumbnailUrl,
    missing: false,
    insertable: true,
    provenance: "uploaded",
  };
}

/** What timing needs to know about an overlay's file, read from its registry row (a still when the row is unknown). */
export function overlayAssetFacts(row: StudioVisualAsset | undefined): Pick<AssetFacts, "mediaKind" | "durationSec"> {
  if (!row) return { mediaKind: "image", durationSec: null };
  return { mediaKind: visualMediaKind({ kind: row.kind, contentType: row.contentType ?? "" }), durationSec: row.durationSec };
}

/** How long a library access URL lives (the server's signing window). Bootstrap URLs, which carry no expiry, get it from load. */
export const MEDIA_ACCESS_URL_LIFETIME_MS = ASSET_LIBRARY_ACCESS_URL_SECONDS * 1000;
/** A URL is refreshed this long before it expires, so a request made just before expiry still has time to load. */
export const MEDIA_ACCESS_REFRESH_MARGIN_MS = 60_000;

/** A row the resolver keeps a URL for: an uploaded file that is still present and not given up on. */
function resolvable(asset: StudioVisualAsset): boolean {
  return asset.provenance === "uploaded" && !asset.missing && asset.accessFailed !== true;
}

/** When the resolver should fetch this row's URL again (epoch ms), or null when it has no URL with a known expiry. */
function refreshDueAt(asset: StudioVisualAsset): number | null {
  return asset.accessUrl !== null && typeof asset.accessExpiresAt === "number" ? asset.accessExpiresAt - MEDIA_ACCESS_REFRESH_MARGIN_MS : null;
}

/** The resolver fetches this file's URL now: it has none, or the one it has is about to expire. */
export function needsMediaAccess(asset: StudioVisualAsset, nowMs: number): boolean {
  if (!resolvable(asset)) return false;
  if (asset.accessUrl === null) return true;
  const due = refreshDueAt(asset);
  return due !== null && due <= nowMs;
}

/**
 * The registry with a freshness bound on every file a Media Overlay uses: a row with a URL but no expiry (the
 * bootstrap sends none; another panel may have registered it) is treated as signed when the Studio loaded, the
 * earliest it can have been, so the resolver replaces it before the server's window ends. Rows no overlay uses keep
 * their URL untouched. Returns `assets` itself when nothing changes.
 */
export function withOverlayAccessBound(
  assets: StudioVisualAsset[],
  overlayFileIds: ReadonlySet<string>,
  loadedAtMs: number,
): StudioVisualAsset[] {
  if (!assets.some((asset) => overlayFileIds.has(asset.id) && asset.accessUrl !== null && typeof asset.accessExpiresAt !== "number")) return assets;
  return assets.map((asset) =>
    overlayFileIds.has(asset.id) && asset.accessUrl !== null && typeof asset.accessExpiresAt !== "number"
      ? { ...asset, accessExpiresAt: loadedAtMs + MEDIA_ACCESS_URL_LIFETIME_MS }
      : asset,
  );
}

/** What the resolver writes into a registry entry. */
export type MediaAccessSettlement = { accessUrl: string; accessExpiresAt: number } | { accessFailed: true };

/**
 * Fetches the URL of each registered library file that needs one (`needsMediaAccess`), one request in flight
 * per asset id however many overlays use it, and hands the answer to `settle`, which writes the registry entry:
 * the URL and its expiry, or `accessFailed` (the layer then offers "Try again", `invalidateMediaAccess`). It keeps
 * one timer for the earliest refresh due among the rows it last saw, so a URL is replaced before it expires; a
 * timer that fires late (a sleeping tab) still finds the row due. It never sees the document.
 */
export function createMediaAccessResolver(options: {
  fetchAccess: (assetId: string) => Promise<{ url: string; expiresAt: string }>;
  settle: (assetId: string, result: MediaAccessSettlement) => void;
  now?: () => number;
  setTimer?: (run: () => void, delayMs: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}) {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((run, delayMs) => setTimeout(run, delayMs));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  const inFlight = new Set<string>();
  let latest: readonly StudioVisualAsset[] = [];
  let timer: unknown = null;

  const stopTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const fetch = (id: string) => {
    inFlight.add(id);
    let request: Promise<{ url: string; expiresAt: string }>;
    try {
      request = options.fetchAccess(id);
    } catch (error) {
      request = Promise.reject(error);
    }
    request.then(
      ({ url, expiresAt }) => {
        inFlight.delete(id);
        const parsed = Date.parse(expiresAt);
        options.settle(id, { accessUrl: url, accessExpiresAt: Number.isFinite(parsed) ? parsed : now() + MEDIA_ACCESS_URL_LIFETIME_MS });
      },
      () => {
        inFlight.delete(id);
        options.settle(id, { accessFailed: true });
      },
    );
  };

  const sync = (assets: readonly StudioVisualAsset[]) => {
    latest = assets;
    stopTimer();
    const at = now();
    let nextDue: number | null = null;
    for (const asset of assets) {
      if (inFlight.has(asset.id)) continue;
      if (needsMediaAccess(asset, at)) {
        fetch(asset.id);
        continue;
      }
      const due = resolvable(asset) ? refreshDueAt(asset) : null;
      if (due !== null && (nextDue === null || due < nextDue)) nextDue = due;
    }
    if (nextDue !== null) timer = setTimer(() => sync(latest), Math.max(0, nextDue - at));
  };

  return {
    /** Runs after every registry change. */
    sync,
    /** Stops the refresh timer (the Studio unmounted); the next `sync` starts it again. */
    dispose: stopTimer,
  };
}

/** The registry after `settle`: only the entry for `assetId` changes, and only when it is still registered. */
export function settleMediaAccess(assets: readonly StudioVisualAsset[], assetId: string, result: MediaAccessSettlement): StudioVisualAsset[] {
  return assets.map((asset) => {
    if (asset.id !== assetId) return asset;
    return "accessUrl" in result
      ? { ...asset, accessUrl: result.accessUrl, accessExpiresAt: result.accessExpiresAt, accessFailed: false }
      : { ...asset, accessFailed: true };
  });
}

/**
 * "Try again", or a layer that could not load its URL: forgets the file's URL (expired or not) and its failure,
 * so the resolver fetches a new one. Only rows the resolver can fetch are touched.
 */
export function invalidateMediaAccess(assets: readonly StudioVisualAsset[], assetId: string): StudioVisualAsset[] {
  return assets.map((asset) =>
    asset.id === assetId && asset.provenance === "uploaded" && !asset.missing
      ? { ...asset, accessUrl: null, accessExpiresAt: null, accessFailed: false }
      : asset,
  );
}

// ─── Commands bound to a Studio ─────────────────────────────────────────────

/** What adding a file did. `not-applied`: the session refused the write (read-only, loading, closed); show `refusedEditToast`. */
export type MediaOverlayAddOutcome =
  | { kind: "added"; overlayId: string }
  | { kind: "refused"; reason: MediaOverlayRefusal }
  | { kind: "not-applied"; receipt: Extract<IntentReceipt, { accepted: false }> };

export interface MediaOverlayCommandDeps {
  getDocument: () => EditorDocument;
  writeEdits: (next: StudioEdits, coalesceKey?: string) => IntentReceipt;
  playheadSec: () => number;
  clipBaseDurationSec: () => number;
  visualAssets: () => readonly StudioVisualAsset[];
  registerVisualAsset: (asset: StudioVisualAsset) => void;
  selectMediaOverlay: (id: string | null) => void;
  endCoalesce: () => void;
  newId?: () => string;
}

/** The commands over one Studio's document, history and files. Synchronous: none returns a promise or starts a request. */
export function bindMediaOverlayCommands(deps: MediaOverlayCommandDeps) {
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const edits = () => deps.getDocument().studioEdits;
  const write = (change: (current: StudioEdits) => StudioEdits, coalesceKey?: string) => {
    const current = edits();
    const next = change(current);
    if (next !== current) deps.writeEdits(next, coalesceKey);
  };
  const key = (gesture: string | undefined, name: string, id: string) => (gesture ? `media-overlay-${name}-${gesture}-${id}` : undefined);

  const addOverlayAtCompositeTime = (asset: AssetFacts, compositeSec: number): MediaOverlayAddOutcome => {
    const document = deps.getDocument();
    const result = addMediaOverlay(document.studioEdits, {
      asset,
      atBaseSec: overlayBaseTimeAt(document, compositeSec),
      clipBaseDurationSec: deps.clipBaseDurationSec(),
      newId: newId(),
    });
    if ("refused" in result) return { kind: "refused", reason: result.refused };
    // The file is registered before the write, so the first paint already knows its size and thumbnail.
    if (!deps.visualAssets().some((candidate) => candidate.id === asset.id)) deps.registerVisualAsset(libraryVisualAsset(asset));
    const receipt = deps.writeEdits(result.edits);
    if (!receipt.accepted) return { kind: "not-applied", receipt };
    deps.selectMediaOverlay(result.overlayId);
    return { kind: "added", overlayId: result.overlayId };
  };

  return {
    addOverlayAtCompositeTime,
    addOverlayAtPlayhead: (asset: AssetFacts): MediaOverlayAddOutcome => addOverlayAtCompositeTime(asset, deps.playheadSec()),
    /** A canvas drag passes its gesture name to coalesce and calls `endCoalesce` on release. */
    move: (id: string, center: { centerXPct: number; centerYPct: number }, gesture?: string) => write((current) => moveMediaOverlay(current, id, center), key(gesture, "move", id)),
    nudge: (id: string, dxPct: number, dyPct: number, gesture?: string) => write((current) => nudgeMediaOverlay(current, id, dxPct, dyPct), key(gesture, "nudge", id)),
    scale: (id: string, scale: number, gesture?: string) => write((current) => scaleMediaOverlay(current, id, scale), key(gesture, "scale", id)),
    rotate: (id: string, rotationDeg: number, gesture?: string) => write((current) => rotateMediaOverlay(current, id, rotationDeg), key(gesture, "rotate", id)),
    /** The crop dialog's Apply: one undo step. */
    crop: (id: string, crop: StudioMediaOverlay["crop"], sizes: { canvas: { width: number; height: number }; source: { width: number; height: number } }) =>
      write((current) => cropMediaOverlay(current, id, crop, sizes)),
    /** A lane move or edge trim, in base edited seconds; the file's kind and length come from the registry. */
    retime: (id: string, range: { startSec: number; endSec: number }, edge: MediaOverlayEdge, gesture?: string): { kind: "retimed" } | { kind: "refused"; reason: "simultaneous" } => {
      const current = edits();
      const overlay = current.mediaOverlays.find((candidate) => candidate.id === id);
      if (!overlay) return { kind: "retimed" };
      const asset = overlayAssetFacts(deps.visualAssets().find((candidate) => candidate.id === overlay.asset.id));
      const result = retimeMediaOverlay(current, id, range, { edge, asset, clipBaseDurationSec: deps.clipBaseDurationSec() });
      if ("refused" in result) return { kind: "refused", reason: result.refused };
      write(() => result.edits, key(gesture, `retime-${edge}`, id));
      return { kind: "retimed" };
    },
    remove: (id: string) => write((current) => removeMediaOverlays(current, [id])),
    removeMany: (ids: readonly string[]) => write((current) => removeMediaOverlays(current, ids)),
    endCoalesce: deps.endCoalesce,
  };
}

export type MediaOverlayCommands = ReturnType<typeof bindMediaOverlayCommands>;

/**
 * The open clip's overlays, the selection, and the commands. `commands` is null in a read-only Studio
 * (another tab holds the write lease, a viewer, an unresolved draft conflict): selection still works.
 */
export function useMediaOverlayCommands() {
  const {
    studioEdits,
    selectedMediaOverlayId,
    selectMediaOverlay,
    documentWritable,
    getEditorDocument,
    setStudioEdits,
    playbackClock,
    editedTimeMap,
    visualAssets,
    registerVisualAsset,
    retryMediaAccess,
    endCoalesce,
  } = useStudio(
    "studioEdits", "selectedMediaOverlayId", "selectMediaOverlay", "documentWritable", "getEditorDocument", "setStudioEdits", "playbackClock",
    "editedTimeMap", "visualAssets", "registerVisualAsset", "retryMediaAccess", "endCoalesce",
  );
  // Read through refs so the bound commands stay stable while files and the clip length change.
  const assetsRef = useRef(visualAssets);
  assetsRef.current = visualAssets;
  const clipRef = useRef(editedTimeMap.editedDurationSec);
  clipRef.current = editedTimeMap.editedDurationSec;
  const commands = useMemo(
    () =>
      documentWritable
        ? bindMediaOverlayCommands({
            getDocument: getEditorDocument,
            writeEdits: (next, coalesceKey) => setStudioEdits(next, coalesceKey),
            playheadSec: () => playbackClock.getSnapshot(),
            clipBaseDurationSec: () => clipRef.current,
            visualAssets: () => assetsRef.current,
            registerVisualAsset,
            selectMediaOverlay,
            endCoalesce,
          })
        : null,
    [documentWritable, getEditorDocument, setStudioEdits, playbackClock, registerVisualAsset, selectMediaOverlay, endCoalesce],
  );
  return {
    overlays: studioEdits.mediaOverlays,
    selectedId: selectedMediaOverlayId,
    select: selectMediaOverlay,
    readOnly: !documentWritable,
    /** "Try again" on an overlay whose file could not load: fetches a new URL for it. */
    retryAccess: retryMediaAccess,
    commands,
  };
}
