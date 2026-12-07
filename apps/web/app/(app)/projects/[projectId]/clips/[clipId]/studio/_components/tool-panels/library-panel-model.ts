/**
 * The Studio's "My library" panel (plan §5.4, D5, D6): what each tile offers and what each action writes. Every
 * action is synchronous: it reads the document, writes once (one undo step) and reports an outcome; nothing waits
 * on a request (Sol R2-16). The menu and ticket 23's drop on the timeline both go through `bindLibraryActions`, so
 * they cannot differ.
 */

import { visualMediaKind } from "@narriflow/composition-plan";
import {
  ADDED_SCENES_CAP_MESSAGE,
  type AssetLibraryMediaFilter,
  type AssetLibraryMediaRow,
  addedScenesRoomSec,
  type EditorDocument,
  SCENE_BLOCK_MAX_DURATION_SEC,
  STUDIO_EDIT_LIMITS,
  type SceneBlock,
  type SceneContent,
  type StudioEdits,
  sceneBoundaryAnchorSec,
} from "@narriflow/validators";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";
import { formatDuration } from "@/lib/asset-library/format";
import { formatTimecode } from "@/lib/format";
import type { UploadSection } from "@/lib/asset-upload/upload-messages";
import { refusedEditToast } from "../edit-refusal";
import { type AssetFacts, mediaOverlayRefusalToast } from "../media-overlay-commands";
import { addMusicTrack } from "../music-blocks";
import type { IntentReceipt } from "../studio-editing-session";
import type { StudioVisualAsset } from "../studio-shell";
import { libraryVisualAsset, type MediaOverlayAddOutcome } from "../use-media-overlay-commands";

// ─── The list ───────────────────────────────────────────────────────────────

export type LibraryTab = AssetLibraryMediaFilter;
export type LibraryRow = AssetLibraryMediaRow;

export const LIBRARY_TABS: readonly { id: LibraryTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Images" },
  { id: "video", label: "Videos" },
  { id: "audio", label: "Audio" },
];

/** One page of the panel's list (the server's maximum). */
export const LIBRARY_PAGE_SIZE = 48;

/** Where the panel opens the full library. */
export const MANAGE_ASSETS_HREF = "/asset-library";

/** The upload engine's section for a tab: what the picker and a drop may add there. */
export function uploadSectionFor(tab: LibraryTab): UploadSection {
  return tab === "all" ? "media" : tab;
}

const IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.svg,.gif,image/png,image/jpeg,image/webp,image/svg+xml,image/gif";
const VIDEO_ACCEPT = ".mp4,.mov,video/mp4,video/quicktime";
const AUDIO_ACCEPT = ".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a";

/** The picker's `accept` per tab; the engine checks every file again. */
export const LIBRARY_ACCEPT: Readonly<Record<LibraryTab, string>> = {
  all: `${IMAGE_ACCEPT},${VIDEO_ACCEPT},${AUDIO_ACCEPT}`,
  image: IMAGE_ACCEPT,
  video: VIDEO_ACCEPT,
  audio: AUDIO_ACCEPT,
};

// ─── The tile's facts ───────────────────────────────────────────────────────

/** A visual row's kind as the overlay and scene commands see it. */
export function libraryMediaKind(row: Pick<LibraryRow, "kind" | "contentType">): AssetFacts["mediaKind"] {
  return visualMediaKind({ kind: row.kind === "video" ? "video" : "image", contentType: row.contentType });
}

/** What a visual tile already knows, handed to a command with no request first. */
export function libraryAssetFacts(row: LibraryRow): AssetFacts {
  return {
    id: row.id,
    title: row.title,
    fingerprint: row.fingerprint,
    mediaKind: libraryMediaKind(row),
    contentType: row.contentType,
    width: row.width ?? 0,
    height: row.height ?? 0,
    durationSec: row.durationSec,
    thumbnailUrl: row.thumbnailUrl,
  };
}

// ─── The menu ───────────────────────────────────────────────────────────────

export type LibraryAction = "timeline" | "main-track" | "sound-effect" | "manage";

/** The tile menu (plan §5.4). A read-only Studio offers only "Manage assets". */
export function libraryMenuActions(row: Pick<LibraryRow, "kind">, readOnly: boolean): LibraryAction[] {
  if (readOnly) return ["manage"];
  return row.kind === "audio" ? ["timeline", "sound-effect", "manage"] : ["timeline", "main-track", "manage"];
}

export const LIBRARY_ACTION_LABEL: Readonly<Record<LibraryAction, string>> = {
  timeline: "Add to timeline",
  "main-track": "Add to main track",
  "sound-effect": "Add as sound effect",
  manage: "Manage assets",
};

// ─── Entitlements ───────────────────────────────────────────────────────────

export interface LibraryEntitlements {
  /** The uploads prompt, null when the plan may use its own uploads. */
  uploads: UpgradePrompt | null;
  /** The scenes prompt, null when it would not help. */
  scenes: UpgradePrompt | null;
  sceneWrite: Readonly<{ images: boolean; videos: boolean }>;
}

/**
 * What an action needs before it runs: nothing, an upgrade (which prompt), or nothing a purchase would fix
 * (`unavailable`). Uploading and every "Add" need the upload entitlement; "Add to main track" also needs scenes
 * of the file's kind. The upload entitlement is asked for first.
 */
export type LibraryGate = { kind: "open" } | { kind: "upgrade"; prompt: UpgradePrompt } | { kind: "unavailable" };

export function libraryGate(action: LibraryAction | "upload", row: Pick<LibraryRow, "kind"> | null, entitlements: LibraryEntitlements): LibraryGate {
  if (action === "manage") return { kind: "open" };
  if (entitlements.uploads) return { kind: "upgrade", prompt: entitlements.uploads };
  if (action !== "main-track") return { kind: "open" };
  const canWrite = row?.kind === "video" ? entitlements.sceneWrite.videos : entitlements.sceneWrite.images;
  if (canWrite) return { kind: "open" };
  return entitlements.scenes ? { kind: "upgrade", prompt: entitlements.scenes } : { kind: "unavailable" };
}

// ─── Add to main track (D5) ─────────────────────────────────────────────────

/** A still image's main-track length. */
export const MAIN_TRACK_IMAGE_SEC = 3;
/** Image, colour and text scenes run 1 to 30 s (`sceneDurationIssue`). */
const IMAGE_SCENE_MIN_SEC = 1;
const IMAGE_SCENE_MAX_SEC = 30;
/** The shortest Scene Block the document takes (`sceneBlockSchema`). */
export const SCENE_BLOCK_MIN_SEC = 0.1;

const micro = (value: number) => Math.round(value * 1e6) / 1e6;

export type MainTrackPlan =
  | { kind: "add"; durationSec: number; content: SceneContent; shortened: boolean }
  | { kind: "no-room" };

/**
 * The Scene Block a library file becomes at the clip end, given the room the 2:00 cap leaves:
 * an image 3 s (or the room, from 1 s); an animated image one loop, 3 to 30 s, within the room; a video from its
 * start for `min(duration, 120, room)`, sound on at 100. Fit contain on black.
 */
export function mainTrackPlan(facts: Pick<AssetFacts, "id" | "fingerprint" | "mediaKind" | "durationSec">, roomSec: number): MainTrackPlan {
  const room = micro(Math.max(0, roomSec));
  const asset = { kind: "visual_asset" as const, id: facts.id, fingerprint: facts.fingerprint };
  if (facts.mediaKind === "video") {
    const full = Math.max(0, facts.durationSec ?? 0);
    const durationSec = micro(Math.min(full, SCENE_BLOCK_MAX_DURATION_SEC, room));
    if (durationSec < SCENE_BLOCK_MIN_SEC) return { kind: "no-room" };
    return {
      kind: "add",
      durationSec,
      shortened: durationSec < micro(full),
      content: { kind: "video", asset, sourceStartSec: 0, sourceEndSec: durationSec, fit: "contain", backgroundColor: "#000000", muted: false, volume: 100 },
    };
  }
  const wanted = facts.mediaKind === "animated-image" ? Math.min(Math.max(MAIN_TRACK_IMAGE_SEC, facts.durationSec ?? 0), IMAGE_SCENE_MAX_SEC) : MAIN_TRACK_IMAGE_SEC;
  const durationSec = micro(Math.min(wanted, room));
  if (durationSec < IMAGE_SCENE_MIN_SEC) return { kind: "no-room" };
  return { kind: "add", durationSec, shortened: false, content: { kind: "image", asset, fit: "contain", backgroundColor: "#000000" } };
}

export type MainTrackInsertion =
  | { kind: "insert"; scene: SceneBlock; shortened: boolean }
  | { kind: "no-room" };

/**
 * "Add to main track" over a document: the Scene Block at the clip end (`sceneBoundaryAnchorSec(doc, "end")`),
 * with no motion. Also the main-track drop of ticket 23 (owner item 11: a drop appends at the end too).
 */
export function mainTrackInsertion(
  document: Pick<EditorDocument, "clipStartSec" | "clipEndSec" | "deletedRanges" | "sceneBlocks">,
  facts: Pick<AssetFacts, "id" | "fingerprint" | "mediaKind" | "durationSec">,
  newId: string,
): MainTrackInsertion {
  const plan = mainTrackPlan(facts, addedScenesRoomSec(document.sceneBlocks));
  if (plan.kind === "no-room") return plan;
  return {
    kind: "insert",
    shortened: plan.shortened,
    scene: {
      id: newId,
      schemaVersion: 1,
      anchorSec: sceneBoundaryAnchorSec(document, "end"),
      durationSec: plan.durationSec,
      content: plan.content,
      motion: { entrance: "none", exit: "none", durationSec: 0.5 },
      templateSnapshot: null,
    },
  };
}

// ─── Audio (D6) ─────────────────────────────────────────────────────────────

/** The Music panel's refusals for "Use" (`music-tab.tsx`), word for word. */
export function musicRefusalToast(kind: "no-room" | "limit"): { title: string; description: string } {
  return kind === "no-room"
    ? { title: "No room for a track here", description: "Move the playhead to open space, or trim the next block." }
    : { title: "The music lane is full", description: "Delete a block to add another track." };
}

/** The SFX tab's volume for a new effect. */
export const SFX_VOLUME = 80;

/** The SFX tab's limit message, as a toast. */
export const SFX_LIMIT_TOAST = {
  title: `This clip has ${STUDIO_EDIT_LIMITS.sfx} sound effects`,
  description: "Remove an effect before adding another.",
} as const;

// ─── The actions, bound to a Studio ─────────────────────────────────────────

export interface Toast {
  type: "success" | "info" | "error";
  title: string;
  description?: string;
}

export interface LibraryActionDeps {
  getDocument: () => EditorDocument;
  /** False in a read-only Studio: every action but "Manage assets" is refused before it runs. */
  writable: () => boolean;
  writeEdits: (update: (current: StudioEdits) => StudioEdits) => void;
  insertSceneBlock: (scene: SceneBlock) => void;
  seekTo: (compositeSec: number) => void;
  /** The playhead, on the composition clock. */
  playheadSec: () => number;
  compositeToBaseEdited: (compositeSec: number) => number;
  clipBaseDurationSec: () => number;
  visualAssets: () => readonly StudioVisualAsset[];
  registerVisualAsset: (asset: StudioVisualAsset) => void;
  selectMusicBlock: (id: string) => void;
  /** Ticket 18's `addOverlayAtPlayhead`, or null when read-only. */
  addOverlayAtPlayhead: ((facts: AssetFacts) => MediaOverlayAddOutcome) | null;
  entitlements: () => LibraryEntitlements;
  openUpgrade: (prompt: UpgradePrompt) => void;
  notify: (toast: Toast) => void;
  openManageAssets: () => void;
  newId?: () => string;
}

/** What an action did, for tests and the drop's feedback. */
export type LibraryActionOutcome =
  | { kind: "added" }
  | { kind: "opened" }
  | { kind: "upgrade" }
  | { kind: "refused"; reason: string }
  | { kind: "read-only" };

export const MAIN_TRACK_ADDED_TOAST = { title: "Added to the end of your clip" } as const;
export const MAIN_TRACK_NO_ROOM_TOAST = {
  title: "No room to add this",
  description: "This clip's added scenes already total 2:00. Shorten or remove one first.",
} as const;
export const LIBRARY_UNAVAILABLE_TOAST = { title: "Not available on this plan", description: "Scenes can't be added on this Workspace's plan." } as const;
const READ_ONLY_TOAST = refusedEditToast({ accepted: false, reason: "read-only" } as Extract<IntentReceipt, { accepted: false }>);

/** "Added the first 1:30" / "Added scenes can total up to 2:00." */
export function mainTrackShortenedToast(durationSec: number): { title: string; description: string } {
  return { title: `Added the first ${formatDuration(Math.floor(durationSec + 1e-6))}`, description: ADDED_SCENES_CAP_MESSAGE };
}

/**
 * The panel's four actions over one Studio. Each checks the gate, then writes once and synchronously: the
 * document has changed (or the refusal toast has shown) by the time it returns.
 */
export function bindLibraryActions(deps: LibraryActionDeps) {
  const newId = deps.newId ?? (() => crypto.randomUUID());

  const pass = (action: LibraryAction, row: Pick<LibraryRow, "kind">): LibraryActionOutcome | null => {
    if (!deps.writable()) {
      deps.notify({ type: "info", ...READ_ONLY_TOAST });
      return { kind: "read-only" };
    }
    const gate = libraryGate(action, row, deps.entitlements());
    if (gate.kind === "upgrade") {
      deps.openUpgrade(gate.prompt);
      return { kind: "upgrade" };
    }
    if (gate.kind === "unavailable") {
      deps.notify({ type: "info", ...LIBRARY_UNAVAILABLE_TOAST });
      return { kind: "refused", reason: "unavailable" };
    }
    return null;
  };

  const register = (facts: AssetFacts) => {
    if (!deps.visualAssets().some((asset) => asset.id === facts.id)) deps.registerVisualAsset(libraryVisualAsset(facts));
  };

  /** A Media Overlay at the playhead (ticket 18), selected. */
  const addToTimeline = (row: LibraryRow): LibraryActionOutcome => {
    if (row.kind === "audio") return addAudio(row);
    const blocked = pass("timeline", row);
    if (blocked) return blocked;
    if (!deps.addOverlayAtPlayhead) {
      deps.notify({ type: "info", ...READ_ONLY_TOAST });
      return { kind: "read-only" };
    }
    const outcome = deps.addOverlayAtPlayhead(libraryAssetFacts(row));
    if (outcome.kind === "refused") {
      deps.notify({ type: "info", ...mediaOverlayRefusalToast(outcome.reason) });
      return { kind: "refused", reason: outcome.reason };
    }
    if (outcome.kind === "not-applied") {
      deps.notify({ type: "info", ...refusedEditToast(outcome.receipt) });
      return { kind: "refused", reason: outcome.receipt.reason };
    }
    return { kind: "added" };
  };

  /** A Scene Block at the clip end; the playhead moves to its start. Shared with ticket 23's main-track drop. */
  const addToMainTrack = (facts: AssetFacts): LibraryActionOutcome => {
    const blocked = pass("main-track", { kind: facts.mediaKind === "video" ? "video" : "image" });
    if (blocked) return blocked;
    const before = deps.getDocument();
    const insertion = mainTrackInsertion(before, facts, newId());
    if (insertion.kind === "no-room") {
      deps.notify({ type: "info", ...MAIN_TRACK_NO_ROOM_TOAST });
      return { kind: "refused", reason: "no-room" };
    }
    // Registered before the write, with no URL: the shell resolves it by asset id afterwards.
    register(facts);
    deps.insertSceneBlock(insertion.scene);
    if (deps.getDocument() === before) {
      deps.notify({ type: "info", title: "Your clip is unchanged", description: "This file couldn't be added to the main track." });
      return { kind: "refused", reason: "not-applied" };
    }
    deps.seekTo(insertion.scene.anchorSec);
    deps.notify(
      insertion.shortened
        ? { type: "success", ...mainTrackShortenedToast(insertion.scene.durationSec) }
        : { type: "success", ...MAIN_TRACK_ADDED_TOAST },
    );
    return { kind: "added" };
  };

  /** The Music panel's "Use" with a library file: `addMusicTrack` at the playhead in base time. */
  const addAudio = (row: Pick<LibraryRow, "id" | "title" | "kind">): LibraryActionOutcome => {
    const blocked = pass("timeline", row);
    if (blocked) return blocked;
    const document = deps.getDocument();
    const result = addMusicTrack(
      document.studioEdits.music.blocks,
      // Audio needs no URL: the preview resolves every audio id.
      { assetId: row.id, url: null, title: row.title },
      deps.compositeToBaseEdited(deps.playheadSec()),
      deps.clipBaseDurationSec(),
      newId(),
    );
    if (result.kind === "no-room" || result.kind === "limit") {
      deps.notify({ type: "info", ...musicRefusalToast(result.kind) });
      return { kind: "refused", reason: result.kind };
    }
    deps.writeEdits((current) => ({ ...current, music: { ...current.music, blocks: result.blocks } }));
    deps.selectMusicBlock(result.blockId);
    return { kind: "added" };
  };

  /** The SFX tab's add: at the playhead (its clock), volume 80. */
  const addSoundEffect = (row: Pick<LibraryRow, "id" | "title" | "kind">): LibraryActionOutcome => {
    const blocked = pass("sound-effect", row);
    if (blocked) return blocked;
    if (deps.getDocument().studioEdits.sfx.length >= STUDIO_EDIT_LIMITS.sfx) {
      deps.notify({ type: "info", ...SFX_LIMIT_TOAST });
      return { kind: "refused", reason: "limit" };
    }
    const startSec = Math.max(0, deps.playheadSec());
    deps.writeEdits((current) => ({
      ...current,
      sfx: [...current.sfx, { id: newId(), assetId: row.id, title: row.title, startSec, volume: SFX_VOLUME }],
    }));
    deps.notify({ type: "success", title: `${row.title} added`, description: `Placed at ${formatTimecode(startSec)}.` });
    return { kind: "added" };
  };

  /** Runs a menu action. */
  const run = (action: LibraryAction, row: LibraryRow): LibraryActionOutcome => {
    switch (action) {
      case "timeline":
        return addToTimeline(row);
      case "main-track":
        return addToMainTrack(libraryAssetFacts(row));
      case "sound-effect":
        return addSoundEffect(row);
      case "manage":
        deps.openManageAssets();
        return { kind: "opened" };
    }
  };

  return { addToTimeline, addToMainTrack, addAudio, addSoundEffect, run };
}

export type LibraryActions = ReturnType<typeof bindLibraryActions>;
