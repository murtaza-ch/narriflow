import { type EditorDocument, type StudioEdits, applyEditorAction, hasUserErrorMessage, userErrorMessage } from "@narriflow/validators";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import type { StudioSessionSnapshot } from "./studio-editing-session";

/**
 * Why saving is stopped, in the terms the save-status popover speaks. Every
 * cause keeps the local edits; the popover only offers ways to continue.
 */
export type SaveIssue =
  /** The plan doesn't include something in the edit; a higher plan does. */
  | { kind: "plan"; message: string; prompt: UpgradePrompt }
  /** Layers whose file was deleted or no longer fits; "Remove missing media" removes exactly these. */
  | { kind: "missing-media"; message: string; layers: MissingMediaLayers }
  /** The server refused the document for a reason editing can undo. */
  | { kind: "rejected"; message: string }
  | { kind: "signed-out" }
  | { kind: "missing" }
  /** Someone saved a newer version. `resolvable` once both versions are loaded. */
  | { kind: "conflict"; resolvable: boolean };

/** A Motion Graphic image slot whose file is gone; the graphic stays and loses only this slot. */
export interface MissingGraphicSlot {
  graphicId: string;
  slot: string;
}

/**
 * The layers a refusal names, by kind (the server's `details`). Graphics are named by their dead slots
 * (`details.graphicSlots`), which the server decides; the Studio never guesses a slot from its file registry.
 */
export interface MissingMediaLayers {
  overlayIds: readonly string[];
  sceneBlockIds: readonly string[];
  placementIds: readonly string[];
  graphicSlots: readonly MissingGraphicSlot[];
  musicBlockIds: readonly string[];
  sfxIds: readonly string[];
}

/** Refusals that name layers whose file is gone or no longer fits, which "Remove missing media" answers. */
export const MISSING_MEDIA_CODES = ["visual_broll_asset_invalid", "media_overlay_asset_invalid", "library_media_missing"] as const;

const LAYER_KEYS = ["overlayIds", "sceneBlockIds", "placementIds", "musicBlockIds", "sfxIds"] as const;

function graphicSlotsFrom(value: unknown): MissingGraphicSlot[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const { graphicId, slot } = (item ?? {}) as Record<string, unknown>;
    return typeof graphicId === "string" && typeof slot === "string" ? [{ graphicId, slot }] : [];
  });
}

/** The named layers in `details`, or null when it names none. */
export function missingMediaLayersFrom(details: Record<string, unknown> | null): MissingMediaLayers | null {
  const ids = (key: (typeof LAYER_KEYS)[number]) => {
    const value = details?.[key];
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  };
  const layers: MissingMediaLayers = {
    ...(Object.fromEntries(LAYER_KEYS.map((key) => [key, ids(key)])) as Record<(typeof LAYER_KEYS)[number], string[]>),
    graphicSlots: graphicSlotsFrom(details?.graphicSlots),
  };
  return LAYER_KEYS.some((key) => layers[key].length > 0) || layers.graphicSlots.length > 0 ? layers : null;
}

/**
 * The document without exactly the named layers: overlays, B-roll placements, Music Blocks and sound
 * effects are removed, scene blocks are deleted the editor's own way (returned so the caller dispatches
 * the same deletes), and a graphic loses exactly the named image slots and keeps the rest. An id or slot
 * the document no longer has is ignored.
 */
export function withoutMissingMedia(
  document: EditorDocument,
  layers: MissingMediaLayers,
): { sceneBlockIds: string[]; studioEdits: StudioEdits } {
  const sceneBlockIds = document.sceneBlocks.filter((scene) => layers.sceneBlockIds.includes(scene.id)).map((scene) => scene.id);
  let next = document;
  for (const id of sceneBlockIds) next = applyEditorAction(next, { type: "deleteSceneBlock", id });
  const edits = next.studioEdits;
  const has = (ids: readonly string[]) => {
    const set = new Set(ids);
    return (item: { id: string }) => !set.has(item.id);
  };
  const deadSlots = new Map<string, Set<string>>();
  for (const { graphicId, slot } of layers.graphicSlots) deadSlots.set(graphicId, (deadSlots.get(graphicId) ?? new Set<string>()).add(slot));
  const musicBlocks = edits.music.blocks.filter(has(layers.musicBlockIds));
  return {
    sceneBlockIds,
    studioEdits: {
      ...edits,
      mediaOverlays: edits.mediaOverlays.filter(has(layers.overlayIds)),
      visualBroll: edits.visualBroll.filter(has(layers.placementIds)),
      music: musicBlocks.length === edits.music.blocks.length ? edits.music : { ...edits.music, blocks: musicBlocks },
      sfx: edits.sfx.filter(has(layers.sfxIds)),
      motionGraphics: edits.motionGraphics.map((graphic) => {
        const slots = deadSlots.get(graphic.id);
        if (!slots || !Object.keys(graphic.images).some((slot) => slots.has(slot))) return graphic;
        return { ...graphic, images: Object.fromEntries(Object.entries(graphic.images).filter(([slot]) => !slots.has(slot))) };
      }),
    },
  };
}

/** `removedMissingMedia` of a reset response (0 when absent). */
export function removedMissingMediaOf(body: unknown): number {
  const value = (body as { removedMissingMedia?: unknown } | null)?.removedMissingMedia;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

/** The notice after a reset that left out layers whose files were deleted; null when it left none out. */
export function missingMediaToast(removed: number): { title: string; description: string } | null {
  if (!(removed > 0)) return null;
  return {
    title: "Reset finished",
    description: removed === 1 ? "1 item used a file that was deleted and was left out." : `${removed} items used files that were deleted and were left out.`,
  };
}

export function saveIssueFor(
  cloud: StudioSessionSnapshot["cloud"],
  status: StudioSessionSnapshot["status"],
): SaveIssue | null {
  switch (cloud.state) {
    case "authentication-lost":
      return { kind: "signed-out" };
    case "missing":
      return { kind: "missing" };
    case "revision-conflict":
      return { kind: "conflict", resolvable: status === "conflict" };
    case "rejected": {
      const code = cloud.rejectionCode ?? "";
      const details = cloud.rejection?.details ?? null;
      if ((MISSING_MEDIA_CODES as readonly string[]).includes(code)) {
        const layers = missingMediaLayersFrom(details);
        if (layers) return { kind: "missing-media", message: userErrorMessage(code) ?? "A file in this clip was deleted.", layers };
      }
      const message = cloud.rejection?.message ?? null;
      const prompt = upgradePromptFromFailure({
        error: code,
        ...(message ? { message } : {}),
        ...(details ? { details } : {}),
      });
      if (prompt) {
        return {
          kind: "plan",
          message: message ?? userErrorMessage(code) ?? "Your plan doesn't include this.",
          prompt,
        };
      }
      return {
        kind: "rejected",
        message: hasUserErrorMessage(code)
          ? (userErrorMessage(code) as string)
          : "This change can't be saved.",
      };
    }
    default:
      return null;
  }
}
