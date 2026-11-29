"use client";

/**
 * The Motion Graphic commands of the open clip (motion-graphics spec 2.9), shared by the Graphics
 * panel, the canvas layer and the timeline lane. Every gesture is one undo step: a continuous change
 * (typing in a field, dragging a colour, a canvas drag, a timeline drag) writes with a coalesce key,
 * and its caller ends the burst with `endCoalesce()` (a field's blur, a picker's release, a pointer up).
 */

import { useCallback } from "react";
import { toaster } from "@narriflow/ui/components/toaster";
import { type GraphicFontRole, type StudioMotionGraphic, type TextLayerFontFamily, type VisualAssetReference, findMotionGraphicFamily, findMotionGraphicTemplate } from "@narriflow/validators";
import { type UpgradePrompt, useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "./studio-shell";
import { textLayerSeekTarget } from "./text-layer-commands";
import {
  MAX_MOTION_GRAPHICS,
  type MotionGraphicPatch,
  type MotionGraphicRetime,
  duplicateMotionGraphic,
  fitMotionGraphicFieldText,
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
  } = useStudio(
    "studioEdits", "setStudioEdits", "endCoalesce", "selectedMotionGraphicId", "selectMotionGraphic", "removeMotionGraphic", "playbackClock",
    "compositeToBaseEdited", "baseEditedRangeToComposite", "editedTimeMap", "clipInfo", "upgradePrompts", "seekTo",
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

  /** Seeks to the graphic's first visible frame unless the playhead already shows it (inserted scenes hide it). */
  const show = useCallback(
    (graphic: Pick<StudioMotionGraphic, "startSec" | "endSec">) => {
      const target = textLayerSeekTarget(baseEditedRangeToComposite(graphic.startSec, graphic.endSec), playbackClock.getSnapshot());
      if (target !== null) seekTo(target);
    },
    [baseEditedRangeToComposite, playbackClock, seekTo],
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

  /** A library tile: adds the template at the playhead and selects it, unless the plan locks graphics. */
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
      write((list) => [...list, graphic]);
      selectMotionGraphic(graphic.id);
      show(graphic);
      return { kind: "added", id: graphic.id };
    },
    [locked, refuseAdding, atCap, compositeToBaseEdited, playbackClock, clipDurationSec, write, selectMotionGraphic, show],
  );

  /** A copy right after the original (or stacked); the same plan lock as adding a template. */
  const duplicate = useCallback(
    (id: string): MotionGraphicInsertOutcome => {
      if (locked) return refuseAdding();
      const graphic = graphics.find((candidate) => candidate.id === id);
      if (!graphic) return { kind: "unavailable" };
      if (atCap) {
        fullToast();
        return { kind: "full" };
      }
      const copy = duplicateMotionGraphic(graphic, crypto.randomUUID(), clipDurationSec);
      write((list) => [...list, copy]);
      selectMotionGraphic(copy.id);
      show(copy);
      return { kind: "added", id: copy.id };
    },
    [locked, refuseAdding, graphics, atCap, clipDurationSec, write, selectMotionGraphic, show],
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
   * The text is fitted to the field's grapheme limit and the stored bound first, so the document
   * never refuses the write; returns true when text was cut, for the panel to say so.
   */
  const setField = useCallback(
    (id: string, key: string, value: string): boolean => {
      const graphic = graphics.find((candidate) => candidate.id === id);
      const template = graphic ? findMotionGraphicTemplate(graphic.templateId) : undefined;
      const spec = template ? findMotionGraphicFamily(template.family)?.fields.find((field) => field.key === key) : undefined;
      const fitted = fitMotionGraphicFieldText(value, spec?.maxChars);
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
