"use client";

import { useState } from "react";
import { Box, Flex, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import { toaster } from "@narriflow/ui/components/toaster";
import { PICTURE_EFFECT_LIMITS, TRANSITION_TYPES, type StudioTransitions, type TransitionType } from "@narriflow/validators";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { formatDuration } from "@/lib/format";
import { refusedEditToast } from "../edit-refusal";
import { SeamIcon } from "../seam-icon";
import { useStudio } from "../studio-shell";
import { StudioLockGem } from "../studio-lock-gem";
import {
  applyToAllSeams,
  durationBounds,
  DURATION_STEP_SEC,
  formatSeconds,
  pickTransition,
  removeAllTransitions,
  resolveSeam,
  SEAM_REFUSAL_COPY,
  seamChoice,
  seamDurationSec,
  seamSelectionKey,
  seamRefusal,
  setAutoTransitions,
  setAutoTransitionType,
  setSeamDuration,
  sliderValue,
  TRANSITION_GRID_ORDER,
  TRANSITION_LABELS,
  type TransitionChoice,
  type TransitionEdit,
} from "../transition-commands";
import { PanelSwitch, ValueMenu, ValueSlider } from "./caption-controls";
import { PANEL_PX, PanelButton, SectionLabel } from "./panel-ui";
import { TransitionTile } from "./transition-tile";

const NO_SEAMS: readonly CompositionSeam[] = [];
const AUTO_STYLE_ITEMS = TRANSITION_TYPES.map((type) => ({ value: type, label: TRANSITION_LABELS[type] }));

/** What a refused edit tells the user. `no-effect` is silent: there is nothing to resize. */
function refusalToast(reason: Extract<TransitionEdit, { ok: false }>["reason"]): { title: string; description: string } | null {
  switch (reason) {
    case "no-effect":
      return null;
    case "no-seam":
      return { title: "No cut to transition", description: "Cut the clip or change its layout to make one." };
    case "limit":
      return {
        title: "Transition limit reached",
        description: `A clip holds up to ${PICTURE_EFFECT_LIMITS.seamTransitions} transitions. Remove some, then try again.`,
      };
    default:
      return { title: "This cut can't take a transition", description: SEAM_REFUSAL_COPY[reason] };
  }
}

/** The keys that move a slider's value. Tab, Escape and the Studio's shortcuts are not among them: they pass through. */
const SLIDER_VALUE_KEYS: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"]);
export const changesSliderValue = (key: string): boolean => SLIDER_VALUE_KEYS.has(key);

/** Which cut the panel acts on, and why not when it can't take one. */
function targetReadout(seams: readonly CompositionSeam[], seam: CompositionSeam | null): string | null {
  if (seams.length === 0) return "No cuts to transition yet";
  if (!seam) return null;
  const refusal = seamRefusal(seam);
  return refusal ? SEAM_REFUSAL_COPY[refusal] : `Cut at ${formatDuration(seam.compositionSec)}`;
}

export function TransitionTab() {
  const { layoutTrack, studioEdits, setStudioEdits, getEditorDocument, playbackClock, selectedSeamSourceMs, selectSeam, clipInfo, upgradePrompts } = useStudio(
    "layoutTrack",
    "studioEdits",
    "setStudioEdits",
    "getEditorDocument",
    "playbackClock",
    "selectedSeamSourceMs",
    "selectSeam",
    "clipInfo",
    "upgradePrompts",
  );
  const { openUpgrade } = useUpgrade();
  const [lastPicked, setLastPicked] = useState<TransitionType | null>(null);
  const seams = layoutTrack?.seams ?? NO_SEAMS;
  const { transitions } = studioEdits;
  const seam = resolveSeam(seams, selectedSeamSourceMs);
  const choice = seam ? seamChoice(seam) : null;
  const canSize = seam !== null && seamRefusal(seam) === null && choice !== "none";

  // Adding or changing an effect needs the plan; removing, None and switching off never do (D7).
  const prompt = clipInfo.canUseTransitions ? null : upgradePrompts.transitions;
  const lockTier = prompt?.tier ?? null;
  const needsUpgrade = (): boolean => {
    if (!prompt) return false;
    openUpgrade(prompt);
    return true;
  };

  /** One undo step for one gesture: the edit is computed against the document now, then written once. */
  const run = (make: (current: StudioTransitions) => TransitionEdit, coalesceKey?: string) => {
    const current = getEditorDocument().studioEdits.transitions;
    const edit = make(current);
    if (!edit.ok) {
      const message = refusalToast(edit.reason);
      if (message) toaster.create({ type: "info", ...message });
      return;
    }
    if (edit.transitions !== current) {
      const receipt = setStudioEdits((prev) => ({ ...prev, transitions: edit.transitions }), coalesceKey);
      if (!receipt.accepted) {
        toaster.create({ type: "error", ...refusedEditToast(receipt) });
        return;
      }
    }
    const key = seamSelectionKey(edit.seam);
    if (key !== selectedSeamSourceMs) selectSeam(key);
  };

  const pick = (next: TransitionChoice) => {
    if (next !== "none" && needsUpgrade()) return;
    if (next !== "none") setLastPicked(next);
    run((current) => pickTransition({ transitions: current, seams, selectedKey: selectedSeamSourceMs, playheadSec: playbackClock.getSnapshot(), choice: next }));
  };

  const writeTransitions = (make: (current: StudioTransitions) => StudioTransitions) => {
    const current = getEditorDocument().studioEdits.transitions;
    const next = make(current);
    if (next === current) return;
    const receipt = setStudioEdits((prev) => ({ ...prev, transitions: next }));
    if (!receipt.accepted) toaster.create({ type: "error", ...refusedEditToast(receipt) });
  };

  const applyStyle: TransitionType = (choice && choice !== "none" ? choice : null) ?? lastPicked ?? transitions.auto.type;
  const applyAll = () => {
    if (needsUpgrade()) return;
    const current = getEditorDocument().studioEdits.transitions;
    const durationSec = seam && canSize ? seamDurationSec(seam) : PICTURE_EFFECT_LIMITS.transitionDefaultSec;
    const result = applyToAllSeams({ transitions: current, seams, type: applyStyle, durationSec });
    if (result.applied === 0 && result.leftOut === 0) {
      toaster.create({ type: "info", title: "No cuts can take a transition", description: "Each side of a cut needs 1 s of video." });
      return;
    }
    if (result.transitions !== current) {
      const receipt = setStudioEdits((prev) => ({ ...prev, transitions: result.transitions }));
      if (!receipt.accepted) {
        toaster.create({ type: "error", ...refusedEditToast(receipt) });
        return;
      }
    }
    if (result.leftOut > 0) {
      toaster.create({
        type: "info",
        title: "Transition limit reached",
        description: `${result.applied} cuts have ${TRANSITION_LABELS[applyStyle]}. ${result.leftOut} more would pass the limit of ${PICTURE_EFFECT_LIMITS.seamTransitions}.`,
      });
    }
  };

  const readout = targetReadout(seams, seam);
  const slider = seam && canSize ? durationBounds(seam) : null;
  return (
    <Stack gap="5" px={PANEL_PX} pt="4" pb="5">
      <Box>
        <Flex align="center" justify="space-between" gap="12px" minH="40px">
          <Flex align="center" gap="2" minW="0">
            <Text fontSize="14px" fontWeight="500" color="studio.fg" truncate>
              Auto transitions
            </Text>
            {lockTier ? <StudioLockGem tier={lockTier} size={12} /> : null}
          </Flex>
          <Flex align="center" gap="10px">
            {transitions.auto.enabled ? (
              <ValueMenu
                label="Auto transition style"
                value={transitions.auto.type}
                items={AUTO_STYLE_ITEMS}
                onChange={(type) => {
                  if (needsUpgrade()) return;
                  writeTransitions((current) => setAutoTransitionType(current, type));
                }}
              />
            ) : null}
            <PanelSwitch
              label="Auto transitions"
              checked={transitions.auto.enabled}
              onChange={(on) => {
                if (on && needsUpgrade()) return;
                writeTransitions((current) => setAutoTransitions(current, on));
              }}
            />
          </Flex>
        </Flex>
      </Box>

      {readout ? (
        <Flex align="center" gap="2" px="3" py="2.5" bg="studio.subtle" borderRadius="10px" color="studio.fgMuted" role="status" data-seam-readout="">
          <SeamIcon size={12} />
          <Text fontSize="12.5px" lineHeight="1.4">
            {readout}
          </Text>
        </Flex>
      ) : null}

      <Box>
        <SectionLabel>Custom transitions</SectionLabel>
        <SimpleGrid columns={2} gap="2" role="group" aria-label="Transition effects">
          {TRANSITION_GRID_ORDER.map((tile) => (
            <TransitionTile key={tile} choice={tile} selected={choice === tile} lockTier={lockTier} onPick={pick} />
          ))}
        </SimpleGrid>
      </Box>

      {slider && seam ? (
        <Box
          // A plan without transitions can look at the slider but not move it: the gesture opens the upgrade dialog.
          onPointerDownCapture={prompt ? (event) => { event.stopPropagation(); event.preventDefault(); needsUpgrade(); } : undefined}
          onKeyDownCapture={prompt ? (event) => { if (changesSliderValue(event.key)) { event.stopPropagation(); event.preventDefault(); needsUpgrade(); } } : undefined}
        >
          <SectionLabel action={lockTier ? <StudioLockGem tier={lockTier} size={12} /> : undefined}>Duration</SectionLabel>
          <ValueSlider
            label="Transition duration"
            value={sliderValue(seam)}
            min={slider.min}
            max={slider.max}
            step={DURATION_STEP_SEC}
            format={formatSeconds}
            coalesceKey={`transition-duration-${seam.sourceMs}`}
            onChange={(value, key) => run((current) => setSeamDuration({ transitions: current, seams, selectedKey: selectedSeamSourceMs, durationSec: value }), key)}
          />
        </Box>
      ) : null}

      <Stack gap="3">
        <PanelButton onClick={applyAll}>
          Apply {TRANSITION_LABELS[applyStyle]} to all
          {lockTier ? <StudioLockGem tier={lockTier} size={13} /> : null}
        </PanelButton>
        {transitions.seams.length > 0 || transitions.auto.enabled ? (
          <Box
            as="button"
            alignSelf="center"
            fontSize="12.5px"
            color="studio.fgMuted"
            textDecoration="underline"
            textUnderlineOffset="3px"
            cursor="pointer"
            _hover={{ color: "studio.fg" }}
            onClick={() => {
              writeTransitions(removeAllTransitions);
              selectSeam(null);
            }}
          >
            Remove all transitions
          </Box>
        ) : null}
      </Stack>
    </Stack>
  );
}
