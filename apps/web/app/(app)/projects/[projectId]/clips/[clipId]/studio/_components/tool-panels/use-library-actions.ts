"use client";

/**
 * The library panel's actions bound to the open Studio (`bindLibraryActions`). The menu uses them, and a tile dropped
 * on the timeline (`drop`) runs the same actions with the drop's time in place of the playhead, so a drop and the
 * menu share every gate, length and toast.
 */

import { toaster } from "@narriflow/ui/components/toaster";
import { useMemo, useRef } from "react";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "../studio-shell";
import type { DropTarget } from "../library-drag";
import { formatLaneTime } from "../media-lane-model";
import { overlayCompositeSpan } from "../media-overlay-clock";
import { blockEndSec } from "../music-blocks";
import { useMediaOverlayCommands } from "../use-media-overlay-commands";
import {
  bindLibraryActions,
  type LibraryActionDeps,
  type LibraryActionOutcome,
  type LibraryEntitlements,
  type LibraryRow,
  libraryAssetFacts,
  MANAGE_ASSETS_HREF,
} from "./library-panel-model";

export function openManageAssets(): void {
  window.open(MANAGE_ASSETS_HREF, "_blank", "noopener");
}

/** "Added {file} at {m:ss.s}", at the composition time the layer starts (the requested time if it can't be found). */
function announceAt(row: LibraryRow, placedSec: number | undefined, requestedSec: number): string {
  return `Added ${row.title} at ${formatLaneTime(placedSec ?? requestedSec)}`;
}

export function useLibraryActions() {
  const studio = useStudio(
    "getEditorDocument",
    "documentWritable",
    "setStudioEdits",
    "insertSceneBlock",
    "seekTo",
    "playbackClock",
    "compositeToBaseEdited",
    "editedTimeMap",
    "visualAssets",
    "registerVisualAsset",
    "selectMusicBlock",
    "upgradePrompts",
    "sceneWriteCapabilities",
    "baseEditedToComposite",
  );
  const { commands } = useMediaOverlayCommands();
  const { openUpgrade } = useUpgrade();
  // Read through a ref so the bound actions stay stable while files, prompts and the clip change.
  const latest = useRef({ studio, commands, openUpgrade });
  latest.current = { studio, commands, openUpgrade };
  const entitlements = (): LibraryEntitlements => ({
    uploads: latest.current.studio.upgradePrompts.uploads,
    scenes: latest.current.studio.upgradePrompts.scenes,
    sceneWrite: latest.current.studio.sceneWriteCapabilities,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: everything is read through `latest`.
  const bound = useMemo(() => {
    const deps: LibraryActionDeps = {
      getDocument: () => latest.current.studio.getEditorDocument(),
      writable: () => latest.current.studio.documentWritable,
      writeEdits: (update) => latest.current.studio.setStudioEdits(update),
      insertSceneBlock: (scene) => latest.current.studio.insertSceneBlock(scene),
      seekTo: (sec) => latest.current.studio.seekTo(sec),
      playheadSec: () => latest.current.studio.playbackClock.getSnapshot(),
      compositeToBaseEdited: (sec) => latest.current.studio.compositeToBaseEdited(sec),
      clipBaseDurationSec: () => latest.current.studio.editedTimeMap.editedDurationSec,
      visualAssets: () => latest.current.studio.visualAssets,
      registerVisualAsset: (asset) => latest.current.studio.registerVisualAsset(asset),
      selectMusicBlock: (id) => latest.current.studio.selectMusicBlock(id),
      get addOverlayAtPlayhead() {
        return latest.current.commands?.addOverlayAtPlayhead ?? null;
      },
      entitlements,
      openUpgrade: (prompt) => latest.current.openUpgrade(prompt),
      notify: (toast) => toaster.create(toast),
      openManageAssets,
    };
    const actions = bindLibraryActions(deps);
    /**
     * A tile dropped on the timeline (ticket 23), committed at once: a Media Overlay at the drop time, the menu's
     * "Add to main track", or `addMusicTrack` at the drop's base time. Each is the menu's own action with the drop's
     * time where the playhead would be. Returns the polite announcement, or null when nothing was added.
     */
    const drop = (row: LibraryRow, target: DropTarget): string | null => {
      let outcome: LibraryActionOutcome;
      switch (target.kind) {
        case "none":
          return null;
        case "mainTrack":
          outcome = actions.addToMainTrack(libraryAssetFacts(row));
          return outcome.kind === "added" ? `Added ${row.title} to the end of your clip` : null;
        case "overlay": {
          const commands = latest.current.commands;
          let overlayId: string | null = null;
          const addOverlayAtPlayhead = commands
            ? (facts: Parameters<typeof commands.addOverlayAtCompositeTime>[0]) => {
                const added = commands.addOverlayAtCompositeTime(facts, target.compositeSec);
                if (added.kind === "added") overlayId = added.overlayId;
                return added;
              }
            : null;
          outcome = bindLibraryActions({ ...deps, addOverlayAtPlayhead }).addToTimeline(row);
          if (outcome.kind !== "added") return null;
          // Where it landed (after a scene, moved back from the clip end), as the lane shows it.
          const document = deps.getDocument();
          const placed = document.studioEdits.mediaOverlays.find((candidate) => candidate.id === overlayId);
          return announceAt(row, placed ? overlayCompositeSpan(document, placed)?.startSec : undefined, target.compositeSec);
        }
        case "music": {
          let blockId: string | null = null;
          // The drop's base time replaces the playhead's conversion.
          outcome = bindLibraryActions({
            ...deps,
            compositeToBaseEdited: () => target.baseSec,
            selectMusicBlock: (id) => {
              blockId = id;
              deps.selectMusicBlock(id);
            },
          }).addAudio(row);
          if (outcome.kind !== "added") return null;
          // The block's own start: a bed starts at 0, a swap keeps its block's place.
          const document = deps.getDocument();
          const block = document.studioEdits.music.blocks.find((candidate) => candidate.id === blockId);
          const span = block && overlayCompositeSpan(document, { startSec: block.startSec, endSec: blockEndSec(block, deps.clipBaseDurationSec()) });
          return announceAt(row, span?.startSec, latest.current.studio.baseEditedToComposite(target.baseSec));
        }
      }
    };
    return { actions, drop };
  }, []);
  return { actions: bound.actions, drop: bound.drop, readOnly: !studio.documentWritable, entitlements: entitlements(), openUpgrade };
}
