"use client";

import { useId, useMemo, useState } from "react";
import {
  Box,
  Flex,
  Popover,
  Portal,
  Stack,
  Text,
} from "@chakra-ui/react";
import { Check, ChevronDown, Download } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Spinner } from "@narriflow/ui/components/spinner";
import { CLIP_EXPORT_RESOLUTION_LABELS, PLAN_CATALOG, clip4kRefusal, clipAspectRatioOptions, clipExportResolutionSchema, type ClipExportResolution } from "@narriflow/validators";
import { useUpgrade, type UpgradePrompt } from "@/app/(app)/_components/upgrade";
import { EXPORT_4K_REFUSAL_COPY } from "@/lib/export-4k";
import { useStudio, type AspectRatio } from "./studio-shell";
import { StudioLockGem } from "./studio-lock-gem";
import { resolutionAction } from "./studio-upgrade";
import {
  canSubmitStudioExport,
  removeMotionGraphicsThenExport,
  removeTransitionsThenExport,
  studioEditsWithoutMotionGraphics,
  studioEditsWithoutTransitions,
  studioExportTransitionsUse,
  studioExportBlockReason,
  studioExportMotionGraphicsLocked,
  studioExportTransitionsLocked,
  transitionsRemovalLabel,
  transitionsUseNoun,
} from "./studio-export-policy";
import { SectionLabel, chipProps, tileProps } from "./tool-panels/panel-ui";
import { useAudioAttributions } from "./tool-panels/audio-library";
import { AUDIO_CREDIT_HINT, audioCreditAssetIds, audioCreditLines, joinAudioCredits } from "./tool-panels/audio-credits";
import { CopyCreditButton } from "./tool-panels/credit-copy";

function defaultSelection(aspectRatio: AspectRatio): Record<AspectRatio, boolean> {
  return {
    "9:16": aspectRatio === "9:16",
    "1:1": aspectRatio === "1:1",
    "16:9": aspectRatio === "16:9",
    "4:5": aspectRatio === "4:5",
  };
}

/**
 * 720p / 1080p / 4K. A choice the plan locks stays visible with a gem and never
 * becomes the selection: choosing it opens the upgrade dialog instead. A 4K this
 * clip can't have stays focusable, so a keyboard or screen reader finds out why.
 */
export function ResolutionChoices({
  plan,
  refusal4k,
  prompts,
  resolution,
  onSelect,
  onUpgrade,
}: {
  plan: { can1080pExport: boolean; canExport4k: boolean };
  refusal4k: ReturnType<typeof clip4kRefusal>;
  prompts: { export1080p: UpgradePrompt | null; export4k: UpgradePrompt | null };
  resolution: ClipExportResolution;
  onSelect: (value: ClipExportResolution) => void;
  onUpgrade: (prompt: UpgradePrompt) => void;
}) {
  const reasonId = useId();
  return (
    <>
      <Flex gap="2" role="group" aria-label="Export resolution">
        {clipExportResolutionSchema.options.map((value) => {
          const action = resolutionAction(value, plan, refusal4k);
          const prompt = value === "4k" ? prompts.export4k : prompts.export1080p;
          const lockedPrompt = action === "upgrade" ? prompt : null;
          const unavailable = action === "unavailable";
          return (
            <Flex
              key={value}
              as="button"
              align="center"
              justify="center"
              gap="1.5"
              aria-pressed={resolution === value}
              aria-haspopup={lockedPrompt ? "dialog" : undefined}
              aria-disabled={unavailable || undefined}
              aria-describedby={unavailable ? reasonId : undefined}
              flex="1"
              {...chipProps(resolution === value)}
              {...(unavailable ? { opacity: 0.45, cursor: "not-allowed", _hover: undefined } : { cursor: "pointer" })}
              onClick={() => {
                if (action === "select") onSelect(value);
                else if (lockedPrompt) onUpgrade(lockedPrompt);
              }}
            >
              {CLIP_EXPORT_RESOLUTION_LABELS[value]}
              {lockedPrompt?.tier ? <StudioLockGem tier={lockedPrompt.tier} /> : null}
            </Flex>
          );
        })}
      </Flex>
      {refusal4k ? (
        <Text id={reasonId} fontSize="12px" color="studio.fgSubtle" mt="2" lineHeight="1.5">
          {EXPORT_4K_REFUSAL_COPY[refusal4k]}
        </Text>
      ) : null}
    </>
  );
}

/**
 * A clip whose saved Motion Graphics the plan no longer includes can't export
 * until they are removed or the plan is upgraded.
 */
export function ExportLockNotice({
  feature,
  planName,
  removeLabel,
  onRemove,
  onUpgrade,
  refusal,
}: {
  /** What the clip uses, in a sentence: "motion graphics". */
  feature: string;
  planName: string | null;
  removeLabel: string;
  onRemove: () => void;
  onUpgrade: (() => void) | null;
  /** Why the last remove was refused (view-only tab, conflict, …); shown under the actions. */
  refusal?: string | null;
}) {
  const action = {
    as: "button" as const,
    color: "studio.fg",
    textDecoration: "underline",
    textUnderlineOffset: "3px",
    cursor: "pointer",
  };
  return (
    <Box role="alert" mt="3" fontSize="13px" color="studio.fgMuted" lineHeight="1.5">
      <Text>
        This clip uses {feature}, which {planName ? `needs ${planName} to export` : "your plan can't export"}.
      </Text>
      <Flex mt="1.5" gap="4" wrap="wrap">
        <Box {...action} onClick={onRemove}>
          {removeLabel}
        </Box>
        {onUpgrade ? (
          <Box {...action} color="upgrade.fg" aria-haspopup="dialog" onClick={onUpgrade}>
            Upgrade
          </Box>
        ) : null}
      </Flex>
      {refusal ? (
        <Text mt="1.5" color="studio.fg">
          {refusal}
        </Text>
      ) : null}
    </Box>
  );
}

export function StudioExportMenu() {
  const {
    clipInfo,
    aspectRatio,
    exportState,
    compositionPlanStatus,
    handleExport,
    upgradePrompts,
    editorDocument,
    setStudioEdits,
    studioEdits,
    duration,
    sceneBlocks,
  } = useStudio("duration", "sceneBlocks", "clipInfo", "aspectRatio", "exportState", "compositionPlanStatus", "handleExport", "upgradePrompts", "editorDocument", "setStudioEdits", "studioEdits");
  const creditAssetIds = useMemo(() => audioCreditAssetIds(studioEdits), [studioEdits]);
  const attributions = useAudioAttributions(creditAssetIds);
  const creditLines = useMemo(() => audioCreditLines(studioEdits, attributions), [studioEdits, attributions]);
  const { openUpgrade } = useUpgrade();
  const motionGraphicsLocked = studioExportMotionGraphicsLocked(editorDocument, clipInfo.canUseMotionGraphics);
  const motionGraphicsPrompt = upgradePrompts.motionGraphics;
  const transitionsLocked = studioExportTransitionsLocked(editorDocument, clipInfo.canUseTransitions);
  const transitionsPrompt = upgradePrompts.transitions;
  const transitionsUse = studioExportTransitionsUse(editorDocument);
  const [open, setOpen] = useState(false);
  const [removalRefusal, setRemovalRefusal] = useState<string | null>(null);
  const [selection, setSelection] = useState(() => defaultSelection(aspectRatio));
  const [chosenResolution, setResolution] = useState<ClipExportResolution>(() =>
    clipInfo.can1080pExport ? "1080p" : "720p",
  );
  // Read from the open document, so cutting a long clip short makes 4K available at once.
  const refusal4k = clip4kRefusal({
    sourceSupports4k: clipInfo.sourceSupports4k,
    durationSec: duration + sceneBlocks.reduce((total, block) => total + block.durationSec, 0),
  });
  const resolution = chosenResolution === "4k" && refusal4k ? "1080p" : chosenResolution;
  // The formats' sizes are listed at 1080p; 4K doubles each side.
  const sizeScale = resolution === "4k" ? 2 : 1;

  const selected = clipAspectRatioOptions
    .filter((option) => selection[option.value])
    .map((option) => option.value);
  const cropsTall = clipInfo.sourceIsWide && selected.some((value) => value === "9:16" || value === "4:5");
  const busy = exportState === "exporting";
  const blockReason = studioExportBlockReason(compositionPlanStatus);
  const canSubmit = canSubmitStudioExport({
    compositionPlanStatus,
    exportState,
    selectedVariantCount: selected.length,
    motionGraphicsLocked,
    transitionsLocked,
  });
  // What the export would be once the graphics are gone: the remove action
  // exports only when nothing else still blocks it.
  const canSubmitWithoutGraphics = canSubmitStudioExport({
    compositionPlanStatus,
    exportState,
    selectedVariantCount: selected.length,
    transitionsLocked,
  });
  const canSubmitWithoutTransitions = canSubmitStudioExport({
    compositionPlanStatus,
    exportState,
    selectedVariantCount: selected.length,
    motionGraphicsLocked,
  });

  async function submit() {
    if (!canSubmit) return;
    // Acknowledge the click immediately; the top-bar trigger changes to
    // “Preparing…” while the durable export record is created.
    setOpen(false);
    await handleExport({ aspectRatios: selected, resolution });
  }

  /** One undoable store write, then the export saves that revision and submits it. */
  async function removeMotionGraphicsAndExport() {
    setRemovalRefusal(null);
    const result = await removeMotionGraphicsThenExport({
      remove: () => setStudioEdits(studioEditsWithoutMotionGraphics),
      canExport: canSubmitWithoutGraphics,
      exportNow: () => {
        setOpen(false);
        return handleExport({ aspectRatios: selected, resolution });
      },
    });
    if (result.outcome === "refused") setRemovalRefusal(result.message);
  }

  async function removeTransitionsAndExport() {
    setRemovalRefusal(null);
    const result = await removeTransitionsThenExport({
      remove: () => setStudioEdits(studioEditsWithoutTransitions),
      canExport: canSubmitWithoutTransitions,
      exportNow: () => {
        setOpen(false);
        return handleExport({ aspectRatios: selected, resolution });
      },
    }, transitionsUseNoun(transitionsUse));
    if (result.outcome === "refused") setRemovalRefusal(result.message);
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (details.open && selected.length === 0) {
          setSelection(defaultSelection(aspectRatio));
        }
      }}
      positioning={{ placement: "bottom-end", gutter: 8 }}
    >
      <Popover.Trigger asChild>
        <Button
          size="sm"
          colorPalette="brand"
          variant="solid"
          disabled={exportState === "queued"}
          aria-label="Open export options"
          aria-haspopup="dialog"
        >
          {busy ? <Spinner size="xs" borderTopColor="accent.contrast" /> : <Download size={13} />}
          <Text>
            {busy
              ? "Preparing…"
              : exportState === "queued"
                ? "Queued"
                : blockReason || motionGraphicsLocked || transitionsLocked
                  ? "Export blocked"
                  : "Export"}
          </Text>
          {exportState === "queued" ? <Check size={13} /> : <ChevronDown size={12} aria-hidden />}
        </Button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content
            w="min(340px, calc(100vw - 24px))"
            p="5"
            bg="studio.surface"
            color="studio.fg"
            borderWidth="0"
            borderRadius="14px"
            boxShadow="none"
          >
            <SectionLabel>Formats</SectionLabel>
            <Stack gap="2" role="group" aria-label="Export aspect ratios">
              {clipAspectRatioOptions.map((option) => {
                const checked = selection[option.value];
                return (
                  <Flex
                    key={option.value}
                    as="button"
                    role="checkbox"
                    aria-checked={checked}
                    aria-label={`${option.label} ${option.width * sizeScale}×${option.height * sizeScale}`}
                    align="center"
                    gap="3"
                    h="44px"
                    px="3"
                    textAlign="left"
                    // A checked format is told by its filled box and a soft
                    // accent fill; an outline on top would say it twice.
                    {...tileProps(false)}
                    bg={checked ? "studio.accentSubtle" : "studio.subtle"}
                    _hover={{ bg: checked ? "studio.accentSubtle" : "studio.raised" }}
                    onClick={() =>
                      setSelection((current) => ({
                        ...current,
                        [option.value]: !current[option.value],
                      }))
                    }
                  >
                    <Flex
                      align="center"
                      justify="center"
                      boxSize="18px"
                      flexShrink={0}
                      borderRadius="5px"
                      bg={checked ? "studio.accent" : "transparent"}
                      borderWidth={checked ? "0" : "1.5px"}
                      borderColor="studio.borderControl"
                      color="studio.canvas"
                    >
                      {checked ? <Check size={13} strokeWidth={3} /> : null}
                    </Flex>
                    <Text flex="1" fontSize="14px" color="studio.fg">
                      {option.label}
                    </Text>
                    <Text fontSize="12px" color="studio.fgSubtle" fontVariantNumeric="tabular-nums">
                      {option.width * sizeScale}×{option.height * sizeScale}
                    </Text>
                  </Flex>
                );
              })}
            </Stack>

            {blockReason ? (
              <Text role="alert" mt="3" fontSize="13px" color="studio.danger">
                {blockReason}
              </Text>
            ) : null}
            {motionGraphicsLocked ? (
              <ExportLockNotice
                feature="motion graphics"
                planName={motionGraphicsPrompt?.tier ? PLAN_CATALOG[motionGraphicsPrompt.tier].name : null}
                removeLabel={canSubmitWithoutGraphics ? "Remove motion graphics and export" : "Remove motion graphics"}
                refusal={removalRefusal}
                onRemove={() => void removeMotionGraphicsAndExport()}
                onUpgrade={
                  motionGraphicsPrompt?.tier
                    ? () => {
                        setOpen(false);
                        openUpgrade(motionGraphicsPrompt);
                      }
                    : null
                }
              />
            ) : null}
            {transitionsLocked ? (
              <ExportLockNotice
                feature={transitionsUseNoun(transitionsUse)}
                planName={transitionsPrompt?.tier ? PLAN_CATALOG[transitionsPrompt.tier].name : null}
                removeLabel={transitionsRemovalLabel(transitionsUse, canSubmitWithoutTransitions)}
                refusal={removalRefusal}
                onRemove={() => void removeTransitionsAndExport()}
                onUpgrade={
                  transitionsPrompt?.tier
                    ? () => {
                        setOpen(false);
                        openUpgrade(transitionsPrompt);
                      }
                    : null
                }
              />
            ) : null}

            <Box mt="5">
              <SectionLabel>Resolution</SectionLabel>
              <ResolutionChoices
                plan={clipInfo}
                refusal4k={refusal4k}
                prompts={upgradePrompts}
                resolution={resolution}
                onSelect={setResolution}
                onUpgrade={(prompt) => {
                  setOpen(false);
                  openUpgrade(prompt);
                }}
              />
              {resolution === "4k" && cropsTall ? (
                <Text fontSize="12px" color="studio.fgSubtle" mt="2" lineHeight="1.5">
                  Tall formats crop this wide video, so 4K mostly sharpens captions and graphics.
                </Text>
              ) : null}
              <Text fontSize="12px" color="studio.fgSubtle" mt="2.5" lineHeight="1.5">
                {clipInfo.exportHasWatermark
                  ? "Free-plan exports include a Narriflow watermark. "
                  : "Watermark-free export is included in your plan. "}
                {clipInfo.exportHasWatermark && upgradePrompts.watermark ? (
                  <Box
                    as="button"
                    color="studio.fg"
                    textDecoration="underline"
                    textUnderlineOffset="3px"
                    aria-haspopup="dialog"
                    cursor="pointer"
                    onClick={() => {
                      setOpen(false);
                      openUpgrade(upgradePrompts.watermark!);
                    }}
                  >
                    Remove the watermark
                  </Box>
                ) : null}
              </Text>
            </Box>

            {creditLines.length > 0 ? (
              <Flex align="center" justify="space-between" gap="3" mt="5" p="3" bg="studio.subtle" borderRadius="12px">
                <Stack gap="0.5" minW="0">
                  <Text fontSize="13px" fontWeight="500" color="studio.fg">
                    Music credits
                  </Text>
                  <Text fontSize="12px" color="studio.fgSubtle" lineHeight="1.45">
                    {creditLines.length === 1 ? "1 track needs a credit. " : `${creditLines.length} tracks need a credit. `}
                    {AUDIO_CREDIT_HINT}
                  </Text>
                </Stack>
                <CopyCreditButton text={joinAudioCredits(creditLines)} label="Copy" />
              </Flex>
            ) : null}

            <Flex
              as="button"
              mt="5"
              w="full"
              h="44px"
              align="center"
              justify="center"
              gap="2"
              borderRadius="10px"
              bg="studio.fg"
              border="none"
              color="studio.canvas"
              fontSize="14px"
              fontWeight="500"
              cursor={canSubmit ? "pointer" : "not-allowed"}
              opacity={canSubmit ? 1 : 0.45}
              aria-disabled={!canSubmit}
              transition="opacity 120ms ease"
              _hover={canSubmit ? { opacity: 0.9 } : undefined}
              onClick={canSubmit ? () => void submit() : undefined}
            >
              {busy ? <Spinner size="xs" /> : <Download size={15} />}
              {busy
                ? "Saving first…"
                : `Export ${selected.length} ${selected.length === 1 ? "format" : "formats"}`}
            </Flex>
            <Text mt="2.5" fontSize="12px" color="studio.fgSubtle" textAlign="center">
              You can leave while it renders.
            </Text>
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}
