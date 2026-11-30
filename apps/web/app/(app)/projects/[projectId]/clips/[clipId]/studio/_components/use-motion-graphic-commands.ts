"use client";

/**
 * The Motion Graphic commands of the open clip (motion-graphics spec 2.9), shared by the Graphics
 * panel, the canvas layer and the timeline lane. Every gesture is one undo step: a continuous change
 * (typing in a field, dragging a colour, a canvas drag, a timeline drag) writes with a coalesce key,
 * and its caller ends the burst with `endCoalesce()` (a field's blur, a picker's release, a pointer up).
 */

import { useCallback, useRef } from "react";
import { toaster } from "@narriflow/ui/components/toaster";
import { type GraphicFontRole, type StudioMotionGraphic, type TextLayerFontFamily, clipAspectRatioOptions, findMotionGraphicFamily, findMotionGraphicTemplate } from "@narriflow/validators";
import { platformSafeBand } from "@/lib/platform-safe-zones";
import { useLoadedBrandFonts } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { type UpgradePrompt, useUpgrade } from "@/app/(app)/_components/upgrade";
import { useStudio } from "./studio-shell";
import { textLayerSeekTarget } from "./text-layer-commands";
import { measureCaptionReach, motionGraphicRestBox } from "./motion-graphic-scene";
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
  setMotionGraphicTimes,
} from "./motion-graphic-commands";

/**
 * What adding a graphic (a template or a duplicate) did. `added`: it is in the document at once, at its default place;
 * `placement` settles when it has moved clear of the captions (or stayed). `upgrade`: the plan locks graphics, nothing
 * was added, and the upgrade dialog opened.
 */
export type MotionGraphicInsertOutcome =
  | { kind: "added"; id: string; placement: Promise<void> }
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
    captionLayers,
    captionSceneCuts,
    aspectRatio,
    getHistoryRevision,
  } = useStudio(
    "studioEdits", "setStudioEdits", "endCoalesce", "selectedMotionGraphicId", "selectMotionGraphic", "removeMotionGraphic", "playbackClock",
    "compositeToBaseEdited", "baseEditedRangeToComposite", "editedTimeMap", "clipInfo", "upgradePrompts", "seekTo", "captionLayers", "captionSceneCuts", "aspectRatio", "getHistoryRevision",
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

  /**
   * `graphic` moved up or down so its rest box clears the captions shown during its span and stays in
   * the platform-safe band of the previewed target (`motionGraphicInsertPlacement`); unmoved when its
   * program cannot load.
   */
  const placeClearOfCaptions = useCallback(
    async (graphic: StudioMotionGraphic): Promise<StudioMotionGraphic> => {
      const option = clipAspectRatioOptions.find((candidate) => candidate.value === aspectRatio) ?? clipAspectRatioOptions[0]!;
      const canvas = { width: option.width, height: option.height };
      const box = await motionGraphicRestBox(graphic, canvas);
      if (!box) return graphic;
      // What the captions paint while the graphic shows, measured from the painters (a Scene Style's tail included).
      const fps = clipInfo.renderFrameRate.numerator / clipInfo.renderFrameRate.denominator;
      const ranges = baseEditedRangeToComposite(graphic.startSec, graphic.endSec);
      const captions = graphic.hideCaptions ? null : await measureCaptionReach({ layers: captionLayers, cuts: captionSceneCuts, ranges, canvas, fps, uploads });
      const safe = platformSafeBand(aspectRatio);
      const centerY = motionGraphicInsertPlacement({
        defaultCenterY: graphic.centerY,
        box: { top: (box.y1 / canvas.height) * 100, bottom: (box.y2 / canvas.height) * 100 },
        captions,
        safe: { top: safe.top * 100, bottom: safe.bottom * 100 },
      });
      return { ...graphic, centerY };
    },
    [aspectRatio, captionLayers, captionSceneCuts, clipInfo.renderFrameRate, baseEditedRangeToComposite, uploads],
  );

  // What a placement is measured from besides the document: the previewed target, the brand fonts loaded in the page
  // and the render's frame grid. None of them is in the editing history, so a pending move compares them on completion.
  // (Caption layers follow from the document and the target; they are rebuilt after every write, so they are not compared.)
  const frameGrid = `${clipInfo.renderFrameRate.numerator}/${clipInfo.renderFrameRate.denominator}`;
  const measuredFrom = useRef({ aspectRatio, uploads, frameGrid });
  const previous = measuredFrom.current;
  if (previous.aspectRatio !== aspectRatio || previous.uploads !== uploads || previous.frameGrid !== frameGrid) measuredFrom.current = { aspectRatio, uploads, frameGrid };

  /**
   * Adds `graphic` at once (unless the clip filled up meanwhile), selects it and brings it on screen; with `place`, then
   * moves it clear of the captions when that measurement resolves. Measuring never holds the insert up. The move lands
   * only while the editing history is exactly where the insert left it (`getHistoryRevision`) and the preview still shows
   * what it was measured on (`measuredFrom`: target, loaded fonts, frame grid), so it joins the insert's undo step and
   * fits what is on screen; after any edit, gesture end, undo, redo, segment edit, replacement or target switch in
   * between it is dropped and the graphic stays where it is.
   */
  const add = useCallback(
    (graphic: StudioMotionGraphic, place: boolean): MotionGraphicInsertOutcome => {
      const step = `motion-graphic-insert-${graphic.id}`;
      write((list) => (list.length >= MAX_MOTION_GRAPHICS ? list : [...list, graphic]), step);
      const inserted = getHistoryRevision();
      const measuredOn = measuredFrom.current;
      selectMotionGraphic(graphic.id);
      show(graphic);
      const placement = !place
        ? Promise.resolve()
        : placeClearOfCaptions(graphic).then(
            (placed) => {
              if (placed.centerY === graphic.centerY || getHistoryRevision() !== inserted || measuredFrom.current !== measuredOn) return;
              write((list) => patchMotionGraphic(list, graphic.id, { centerY: placed.centerY }), step);
            },
            (error: unknown) => {
              console.warn(JSON.stringify({ level: "warn", message: "motion graphic placement failed", error: error instanceof Error ? error.message : String(error) }));
            },
          );
      return { kind: "added", id: graphic.id, placement };
    },
    [write, getHistoryRevision, selectMotionGraphic, show, placeClearOfCaptions],
  );

  /** A library tile: adds the template at the playhead and selects it, then moves it clear of the captions; unless the plan locks graphics. */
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
      const copy = duplicateMotionGraphic(graphic, crypto.randomUUID(), clipDurationSec);
      return add(copy, copy.startSec !== graphic.startSec);
    },
    [locked, refuseAdding, graphics, atCap, clipDurationSec, add],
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
    endCoalesce,
  };
}

export type MotionGraphicCommands = ReturnType<typeof useMotionGraphicCommands>;
