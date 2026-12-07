"use client";

/**
 * The library panel's actions bound to the open Studio (`bindLibraryActions`). The menu uses them; ticket 23's
 * drop on the main track calls `addToMainTrack` from here too, so both write the same Scene Block.
 */

import { toaster } from "@narriflow/ui/components/toaster";
import { useMemo, useRef } from "react";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "../studio-shell";
import { useMediaOverlayCommands } from "../use-media-overlay-commands";
import { bindLibraryActions, type LibraryEntitlements, MANAGE_ASSETS_HREF } from "./library-panel-model";

export function openManageAssets(): void {
  window.open(MANAGE_ASSETS_HREF, "_blank", "noopener");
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
  const actions = useMemo(
    () =>
      bindLibraryActions({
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
      }),
    [],
  );
  return { actions, readOnly: !studio.documentWritable, entitlements: entitlements(), openUpgrade };
}
