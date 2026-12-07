"use client";

import { Box, Flex, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import { toaster } from "@narriflow/ui/components/toaster";
import { AUTO_ZOOM_STYLES, type AnimationType, PICTURE_EFFECT_LIMITS, type StudioAnimations } from "@narriflow/validators";
import { planAutoZoomBlocks } from "@narriflow/composition-plan";
import { PlanBadge, useUpgrade } from "@/app/(app)/_components/upgrade";
import { manualBrollPreviewWindow } from "../broll-preview";
import {
  autoZoomBrollRanges,
  CUSTOM_ANIMATION_ORDER,
  insertAnimationBlock,
  setAutoZoomStyle,
  styleChangeRetypes,
  turnAutoZoomOff,
  turnAutoZoomOn,
} from "../animation-commands";
import { refusedEditToast } from "../edit-refusal";
import { useStudio } from "../studio-shell";
import { PanelSwitch } from "./caption-controls";
import { PANEL_PX, SectionLabel } from "./panel-ui";
import { TransitionTile } from "./transition-tile";

/** Animations are quiet wide tiles, as OpusClip's: two to a row. */
const TILE_RATIO = "4 / 3";

/**
 * The Transitions tool's Animation tab (decisions.md D6 to D8): Auto zoom (a switch and its two styles) and the six custom
 * animations. A custom tile always inserts a block at the playhead; it never retypes the selected one. Every write is one
 * undo step. Adding needs the plan (a Transitions plan; Pro for turning Auto zoom on), and clearing never does.
 */
export function AnimationTab() {
  const {
    studioEdits,
    setStudioEdits,
    getEditorDocument,
    playbackClock,
    compositeToBaseEdited,
    selectAnimationBlock,
    clipInfo,
    upgradePrompts,
    layoutTrack,
    brollUrl,
    brollPreviewAsset,
    editedTimeMap,
  } = useStudio(
    "studioEdits",
    "setStudioEdits",
    "getEditorDocument",
    "playbackClock",
    "compositeToBaseEdited",
    "selectAnimationBlock",
    "clipInfo",
    "upgradePrompts",
    "layoutTrack",
    "brollUrl",
    "brollPreviewAsset",
    "editedTimeMap",
  );
  const { openUpgrade } = useUpgrade();
  const { autoZoom } = studioEdits.animations;

  const transitionsPrompt = clipInfo.canUseTransitions ? null : upgradePrompts.transitions;
  const autoZoomPrompt = clipInfo.canUseAutoZoom ? null : upgradePrompts.autoZoom;
  const open = (prompt: typeof transitionsPrompt): boolean => {
    if (!prompt) return false;
    openUpgrade(prompt);
    return true;
  };

  /** One undo step: the change is computed against the document now, then written once. False when it was refused. */
  const write = (make: (current: StudioAnimations) => StudioAnimations): boolean => {
    const current = getEditorDocument().studioEdits.animations;
    const next = make(current);
    if (next === current) return true;
    const receipt = setStudioEdits((prev) => ({ ...prev, animations: next }));
    if (receipt.accepted) return true;
    toaster.create({ type: "error", ...refusedEditToast(receipt) });
    return false;
  };

  const toggleAutoZoom = (on: boolean) => {
    if (!on) {
      write(turnAutoZoomOff);
      return;
    }
    if (open(autoZoomPrompt)) return;
    if (!layoutTrack) {
      toaster.create({ type: "info", title: "The preview is still loading", description: "Auto zoom reads the clip's cuts. Try again in a moment." });
      return;
    }
    const document = getEditorDocument();
    const manualWindow = brollUrl ? manualBrollPreviewWindow(editedTimeMap.editedDurationSec, brollPreviewAsset?.url === brollUrl ? brollPreviewAsset.durationSec : null) : null;
    const planned = planAutoZoomBlocks({
      document,
      plan: { seams: layoutTrack.seams },
      style: document.studioEdits.animations.autoZoom.style,
      newId: () => crypto.randomUUID(),
      brollRanges: autoZoomBrollRanges({ visualBroll: document.studioEdits.visualBroll, manualWindow }),
      language: clipInfo.captionLanguage,
    });
    if (!write((current) => turnAutoZoomOn(current, planned))) return;
    if (planned.length === 0) {
      toaster.create({ type: "info", title: "No zoom points found", description: "Auto zoom is on, but nothing in this clip stood out. Add an animation by hand." });
    }
  };

  const pickStyle = (style: (typeof AUTO_ZOOM_STYLES)[number]) => {
    // Retyping the placed blocks is a block change the plan must include; storing the style while it is off is free.
    if (styleChangeRetypes(getEditorDocument().studioEdits.animations, style) && open(transitionsPrompt)) return;
    write((current) => setAutoZoomStyle(current, style));
  };

  const insert = (type: AnimationType) => {
    if (open(transitionsPrompt)) return;
    const result = insertAnimationBlock({
      blocks: getEditorDocument().studioEdits.animations.blocks,
      type,
      playheadSec: compositeToBaseEdited(playbackClock.getSnapshot()),
      clipDurationSec: editedTimeMap.editedDurationSec,
      newId: crypto.randomUUID(),
    });
    if (!result.ok) {
      toaster.create(
        result.reason === "limit"
          ? { type: "info", title: "Animation limit reached", description: `A clip holds up to ${PICTURE_EFFECT_LIMITS.animationBlocks} animations. Delete one, then try again.` }
          : { type: "info", title: "No room for an animation here", description: `Move the playhead to an open part of the clip. An animation needs ${PICTURE_EFFECT_LIMITS.animationMinSec} s.` },
      );
      return;
    }
    if (write((current) => ({ ...current, blocks: result.blocks }))) selectAnimationBlock(result.block.id);
  };

  const lockTier = transitionsPrompt?.tier ?? null;
  return (
    <Stack gap="5" px={PANEL_PX} pt="4" pb="5">
      <Box>
        <Flex align="center" justify="space-between" gap="12px" minH="40px">
          <Flex align="center" gap="2" minW="0">
            <Text fontSize="14px" fontWeight="500" color="studio.fg" truncate>
              Auto zoom
            </Text>
            {autoZoomPrompt?.tier ? <PlanBadge tier={autoZoomPrompt.tier} /> : null}
          </Flex>
          <PanelSwitch label="Auto zoom" checked={autoZoom.enabled} onChange={toggleAutoZoom} />
        </Flex>
        <SimpleGrid columns={2} gap="2" mt="2.5" role="group" aria-label="Auto zoom style">
          {AUTO_ZOOM_STYLES.map((style) => (
            <TransitionTile key={style} choice={style} selected={autoZoom.style === style} lockTier={null} ratio={TILE_RATIO} onPick={pickStyle} />
          ))}
        </SimpleGrid>
      </Box>

      <Box>
        <SectionLabel>Custom animations</SectionLabel>
        <SimpleGrid columns={2} gap="2" role="group" aria-label="Custom animations">
          {CUSTOM_ANIMATION_ORDER.map((type) => (
            <TransitionTile key={type} choice={type} lockTier={lockTier} ratio={TILE_RATIO} onPick={insert} />
          ))}
        </SimpleGrid>
      </Box>
    </Stack>
  );
}
