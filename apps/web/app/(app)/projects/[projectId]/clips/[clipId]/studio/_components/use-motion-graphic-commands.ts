"use client";

/**
 * The Motion Graphic commands of the open clip (motion-graphics spec 2.9), shared by the Graphics
 * panel, the canvas layer and the timeline lane. Every gesture is one undo step: a continuous change
 * (typing in a field, dragging a colour, a canvas drag, a timeline drag) writes with a coalesce key,
 * and its caller ends the burst with `endCoalesce()` (a field's blur, a picker's release, a pointer up).
 */

import { useCallback, useLayoutEffect, useState } from "react";
import { toaster } from "@narriflow/ui/components/toaster";
import { type GraphicFontRole, type StudioMotionGraphic, type TextLayerFontFamily, type VisualAssetReference, clipAspectRatioOptions, findMotionGraphicFamily, findMotionGraphicTemplate } from "@narriflow/validators";
import { platformSafeBand } from "@/lib/platform-safe-zones";
import { useLoadedBrandFonts } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { type UpgradePrompt, useUpgrade } from "@/app/(app)/_components/upgrade";
import { copyAddsUpload } from "@/lib/brand-uploads";
import { useStudio } from "./studio-shell";
import { textLayerSeekTarget } from "./text-layer-commands";
import { createMotionGraphicSettle, motionGraphicHoldSeek } from "./motion-graphic-hold";
import { captionReachNow, motionGraphicHoldNow, motionGraphicPrograms, motionGraphicRestBoxNow } from "./motion-graphic-scene";
import {
  MAX_MOTION_GRAPHICS,
  type MotionGraphicPatch,
  type MotionGraphicRetime,
  duplicateMotionGraphic,
  fitMotionGraphicFieldText,
  motionGraphicInsertPlacement,
  newMotionGraphic,
  patchMotionGraphic,
  retimeMotionGraphic,
  setMotionGraphicColour,
  setMotionGraphicField,
  setMotionGraphicFont,
  setMotionGraphicImage,
  setMotionGraphicTimes,
} from "./motion-graphic-commands";

/** What adding a graphic (a template or a duplicate) did. `upgrade`: the plan locks graphics, nothing was added, and the upgrade dialog opened. */
export type MotionGraphicInsertOutcome =
  | { kind: "added"; id: string }
  | { kind: "upgrade"; prompt: UpgradePrompt | null }
  | { kind: "full" }
  | { kind: "unavailable" };

/** The previewed target's canvas (canvas px). */
function canvasOf(aspectRatio: string): { width: number; height: number } {
  const option = clipAspectRatioOptions.find((candidate) => candidate.value === aspectRatio) ?? clipAspectRatioOptions[0]!;
  return { width: option.width, height: option.height };
}

const fullToast = () => toaster.create({ type: "info", title: `A clip holds up to ${MAX_MOTION_GRAPHICS} motion graphics`, description: "Delete one to add another." });

export function useMotionGraphicCommands() {
  const {
    studioEdits,
    setStudioEdits,
    endCoalesce,
    selectedMotionGraphicId,
    selectMotionGraphic,
    removeMotionGraphic,
    playbackClock,
    compositeToBaseEdited,
    baseEditedRangeToComposite,
    editedTimeMap,
    clipInfo,
    upgradePrompts,
    seekTo,
    captionLayers,
    captionSceneCuts,
    aspectRatio,
    isPlaying,
    visualAssets,
  } = useStudio(
    "studioEdits", "setStudioEdits", "endCoalesce", "selectedMotionGraphicId", "selectMotionGraphic", "removeMotionGraphic", "playbackClock",
    "compositeToBaseEdited", "baseEditedRangeToComposite", "editedTimeMap", "clipInfo", "upgradePrompts", "seekTo", "captionLayers", "captionSceneCuts", "aspectRatio", "isPlaying", "visualAssets",
  );
  const graphics = studioEdits.motionGraphics;
  const clipDurationSec = editedTimeMap.editedDurationSec;
  const atCap = graphics.length >= MAX_MOTION_GRAPHICS;
  // A plan without Motion Graphics (Free, or a downgrade) adds none: a tile and Duplicate open the
  // upgrade dialog instead. Existing graphics stay editable, deletable and saved; only adding and
  // exporting are gated.
  const locked = !clipInfo.canUseMotionGraphics;
  const upgradePrompt = locked ? upgradePrompts.motionGraphics : null;
  const { openUpgrade } = useUpgrade();
  // The brand fonts loaded in the page: captions in an uploaded face are measured in it, as the preview paints them.
  const uploads = useLoadedBrandFonts();
  const refuseAdding = useCallback((): MotionGraphicInsertOutcome => {
    if (upgradePrompt?.tier) openUpgrade(upgradePrompt);
    return { kind: "upgrade", prompt: upgradePrompt };
  }, [upgradePrompt, openUpgrade]);

  const write = useCallback(
    (change: (graphics: StudioMotionGraphic[]) => StudioMotionGraphic[], coalesceKey?: string) => {
      setStudioEdits((prev) => ({ ...prev, motionGraphics: change(prev.motionGraphics) }), coalesceKey);
    },
    [setStudioEdits],
  );

  // A paused selection's settled seek waits for the family programs the first time (`createMotionGraphicSettle`); it is
  // dropped once its graphic is no longer selected, playback starts or the graphic is deleted.
  const [settle] = useState(createMotionGraphicSettle);
  useLayoutEffect(() => settle.keep(selectedMotionGraphicId, isPlaying, graphics), [settle, selectedMotionGraphicId, isPlaying, graphics]);
  useLayoutEffect(() => settle.cancel, [settle]);

  /**
   * Brings the graphic on screen. Paused, the playhead moves into its settled hold (`motionGraphicHoldNow`) unless it is
   * already there, so a selection never frames an empty canvas: every graphic starts hidden, its intro beginning at its
   * first frame. Before the programs have loaded, that seek waits for them (and is dropped if the user seeks, plays or
   * selects something else meanwhile). While playing, or when no hold can be computed, it seeks to the graphic's first
   * visible frame unless the playhead already shows it (inserted scenes hide it).
   */
  const show = useCallback(
    (graphic: StudioMotionGraphic) => {
      const visible = baseEditedRangeToComposite(graphic.startSec, graphic.endSec);
      const playhead = playbackClock.getSnapshot();
      if (isPlaying) {
        settle.cancel();
        const target = textLayerSeekTarget(visible, playhead);
        if (target !== null) seekTo(target);
        return;
      }
      const canvas = canvasOf(aspectRatio);
      settle.request({
        id: graphic.id,
        programs: motionGraphicPrograms,
        clock: playbackClock,
        seekTo,
        target: (programs) => {
          const hold = programs ? motionGraphicHoldNow(graphic, visible, canvas, programs) : null;
          return hold ? motionGraphicHoldSeek(hold, playhead) : textLayerSeekTarget(visible, playhead);
        },
      });
    },
    [baseEditedRangeToComposite, playbackClock, seekTo, isPlaying, aspectRatio, settle],
  );

  /** Selects a graphic and shows its settings; `seek` brings it on screen. */
  const select = useCallback(
    (id: string, options?: { seek?: boolean }) => {
      selectMotionGraphic(id);
      if (!options?.seek) return;
      const graphic = graphics.find((candidate) => candidate.id === id);
      if (graphic) show(graphic);
    },
    [selectMotionGraphic, graphics, show],
  );

  /**
   * `graphic` moved up or down so its rest box clears the captions shown during its span and stays in the platform-safe
   * band of the previewed target (`motionGraphicInsertPlacement`), from what is measurable at this instant: its rest box
   * once the family programs have loaded, and the captions as the preview paints them (`captionReachNow`). Without a rest
   * box its centre is kept inside the safe band; without measurable captions only the safe band applies. Synchronous:
   * nothing here builds a caption scene or waits for anything.
   */
  const placeClearOfCaptions = useCallback(
    (graphic: StudioMotionGraphic): StudioMotionGraphic => {
      const canvas = canvasOf(aspectRatio);
      const safe = platformSafeBand(aspectRatio);
      const band = { top: safe.top * 100, bottom: safe.bottom * 100 };
      const box = motionGraphicRestBoxNow(graphic, canvas);
      if (!box) return { ...graphic, centerY: Math.min(band.bottom, Math.max(band.top, graphic.centerY)) };
      // What the captions paint while the graphic shows, measured from the painters (a Scene Style's tail included).
      const fps = clipInfo.renderFrameRate.numerator / clipInfo.renderFrameRate.denominator;
      const ranges = baseEditedRangeToComposite(graphic.startSec, graphic.endSec);
      const captions = graphic.hideCaptions ? null : captionReachNow({ layers: captionLayers, cuts: captionSceneCuts, ranges, canvas, fps, uploads });
      const centerY = motionGraphicInsertPlacement({
        defaultCenterY: graphic.centerY,
        box: { top: (box.y1 / canvas.height) * 100, bottom: (box.y2 / canvas.height) * 100 },
        captions,
        safe: band,
      });
      return { ...graphic, centerY };
    },
    [aspectRatio, captionLayers, captionSceneCuts, clipInfo.renderFrameRate, baseEditedRangeToComposite, uploads],
  );

  /**
   * Adds `graphic` (unless the clip filled up), placed clear of the captions when `place`, in one write and one undo step;
   * selects it and brings it on screen.
   */
  const add = useCallback(
    (graphic: StudioMotionGraphic, place: boolean): MotionGraphicInsertOutcome => {
      const placed = place ? placeClearOfCaptions(graphic) : graphic;
      write((list) => (list.length >= MAX_MOTION_GRAPHICS ? list : [...list, placed]));
      selectMotionGraphic(placed.id);
      show(placed);
      return { kind: "added", id: placed.id };
    },
    [write, selectMotionGraphic, show, placeClearOfCaptions],
  );

  /** A library tile: adds the template at the playhead, clear of the captions, and selects it; unless the plan locks graphics. */
  const insert = useCallback(
    (templateId: string): MotionGraphicInsertOutcome => {
      if (locked) return refuseAdding();
      const template = findMotionGraphicTemplate(templateId);
      if (!template) return { kind: "unavailable" };
      if (atCap) {
        fullToast();
        return { kind: "full" };
      }
      const playheadSec = compositeToBaseEdited(playbackClock.getSnapshot());
      const graphic = newMotionGraphic({ id: crypto.randomUUID(), template, playheadSec, clipDurationSec });
      if (!graphic) return { kind: "unavailable" };
      return add(graphic, true);
    },
    [locked, refuseAdding, atCap, compositeToBaseEdited, playbackClock, clipDurationSec, add],
  );

  /**
   * A copy right after the original (or stacked); the same plan lock as adding a template. A copy at
   * another time is placed clear of the captions there, starting from the original's place.
   */
  const duplicate = useCallback(
    (id: string): MotionGraphicInsertOutcome => {
      if (locked) return refuseAdding();
      const graphic = graphics.find((candidate) => candidate.id === id);
      if (!graphic) return { kind: "unavailable" };
      if (atCap) {
        fullToast();
        return { kind: "full" };
      }
      // A graphic holding an uploaded image stays as it is, but a copy would be another use of it, which a plan without uploads refuses.
      const uploadsLock = upgradePrompts.uploads;
      if (copyAddsUpload({ assetIds: Object.values(graphic.images).map((image) => image.id) }, visualAssets, uploadsLock === null)) {
        if (uploadsLock?.tier) openUpgrade(uploadsLock);
        return { kind: "upgrade", prompt: uploadsLock };
      }
      const copy = duplicateMotionGraphic(graphic, crypto.randomUUID(), clipDurationSec);
      return add(copy, copy.startSec !== graphic.startSec);
    },
    [locked, refuseAdding, graphics, atCap, clipDurationSec, add, upgradePrompts.uploads, visualAssets, openUpgrade],
  );

  /** A timeline move or trim; a drag passes its gesture name to coalesce and ends it on release. */
  const retime = useCallback(
    (id: string, change: MotionGraphicRetime, gesture?: string) => {
      write((list) => {
        const graphic = list.find((candidate) => candidate.id === id);
        return graphic ? setMotionGraphicTimes(list, id, retimeMotionGraphic(graphic, change, clipDurationSec)) : list;
      }, gesture ? `motion-graphic-retime-${gesture}-${id}` : undefined);
    },
    [write, clipDurationSec],
  );

  /** Place, scale or Hide captions; a canvas drag passes its gesture name to coalesce. */
  const update = useCallback(
    (id: string, patch: MotionGraphicPatch, gesture?: string) => {
      write((list) => patchMotionGraphic(list, id, patch), gesture ? `motion-graphic-${gesture}-${id}` : undefined);
    },
    [write],
  );

  /**
   * Typing in a content field: one undo step per editing run (the field's blur calls `endCoalesce`).
   * Text is fitted to the stored bound first, so the document never refuses the write, and a text
   * field also to its grapheme limit; returns true when text was cut, for the panel to say so.
   */
  const setField = useCallback(
    (id: string, key: string, value: string): boolean => {
      const graphic = graphics.find((candidate) => candidate.id === id);
      const template = graphic ? findMotionGraphicTemplate(graphic.templateId) : undefined;
      const spec = template ? findMotionGraphicFamily(template.family)?.fields.find((field) => field.key === key) : undefined;
      // A number keeps its whole text (up to the storage bound): the resolver judges all of it, so a
      // cut could turn invalid input into a different valid number. Text fields fit to `maxChars`.
      const fitted = fitMotionGraphicFieldText(value, spec?.kind === "number" ? undefined : spec?.maxChars);
      write((list) => setMotionGraphicField(list, id, key, fitted.text), `motion-graphic-field-${id}-${key}`);
      return fitted.cut;
    },
    [graphics, write],
  );

  const setFont = useCallback(
    (id: string, role: GraphicFontRole, family: TextLayerFontFamily) => {
      write((list) => setMotionGraphicFont(list, id, role, family));
    },
    [write],
  );

  /** A colour drag: one undo step per drag (the picker's release calls `endCoalesce`). */
  const setColour = useCallback(
    (id: string, key: string, hex: string) => {
      write((list) => setMotionGraphicColour(list, id, key, hex), `motion-graphic-colour-${id}-${key}`);
    },
    [write],
  );

  /** An upload placed in (or removed from) an image slot: one undo step. */
  const setImage = useCallback(
    (id: string, key: string, image: VisualAssetReference | null) => {
      write((list) => setMotionGraphicImage(list, id, key, image));
    },
    [write],
  );

  return {
    graphics,
    selectedId: selectedMotionGraphicId,
    clipDurationSec,
    atCap,
    locked,
    upgradePrompt,
    select,
    insert,
    duplicate,
    remove: removeMotionGraphic,
    retime,
    update,
    setField,
    setFont,
    setColour,
    setImage,
    endCoalesce,
  };
}

export type MotionGraphicCommands = ReturnType<typeof useMotionGraphicCommands>;
