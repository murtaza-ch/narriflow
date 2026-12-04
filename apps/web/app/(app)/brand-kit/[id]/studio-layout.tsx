"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Flex, Grid, Popover, Portal, Stack, Text, Tooltip, chakra } from "@chakra-ui/react";
import { ChevronDown, Info } from "lucide-react";
import {
  FIT_CROP_RATIO_LABELS,
  LAYOUT_KIND_LABELS,
  fitCropRatiosForAspect,
  layoutKindsForAspect,
  layoutSummaryLabel,
  toggleAllowedLayout,
  type ClipAspectRatio,
  type FitCropRatio,
  type LayoutKind,
  type LayoutPreference,
  type LayoutPreferences,
} from "@narriflow/validators";
import { FitCropThumb, LayoutThumb } from "@/app/_components/layout-art";
import { Panel } from "../_components/brand-kit-ui";
import { LockedEdit, useProfilePatch, type ProfileEditAccess } from "../_components/profile-editor";

export const LAYOUT_SECTION_COPY = "Choose layouts for each ratio. AI picks one per scene in videos that use this kit.";
export const LAYOUTS_AI_CAN_USE_HINT = "Select every layout you want for this ratio. If you select more than one, AI picks the best one for each scene.";
export const FIT_CROP_HINT = "Only applies when AI uses the Fit layout. Choose the crop ratio for the footage.";

/** The ratio rows in OpusClip's order: two per line. */
const RATIOS: readonly ClipAspectRatio[] = ["9:16", "16:9", "1:1", "4:5"];

/**
 * A thumbnail's width per canvas ratio. Only 9:16 offers the long names (ScreenShare, Gameplay), so its tile is
 * 68px: the width ScreenShare needs at the label size, so every name shows in full.
 */
export const THUMB_WIDTH_PX: Record<ClipAspectRatio, number> = { "9:16": 68, "16:9": 112, "1:1": 72, "4:5": 60 };

/** Sets one ratio's Fit crop; the same crop returns the same object. */
export function withFitCrop(preferences: LayoutPreferences, aspect: ClipAspectRatio, fitCrop: FitCropRatio): LayoutPreferences {
  if (preferences[aspect].fitCrop === fitCrop) return preferences;
  return { ...preferences, [aspect]: { ...preferences[aspect], fitCrop } };
}

/**
 * The kit's layouts as the screen shows them. An edit shows at once and saves through the profile's one writer, like
 * every other profile field; a refetch becomes the draft only once no edit is on its way, so quick picks never
 * flicker back. A refused write falls back to the saved layouts.
 */
function useLayoutDraft(saved: LayoutPreferences) {
  const patch = useProfilePatch();
  const [draft, setDraft] = useState(saved);
  const latest = useRef({ draft: saved, saved, writing: 0 });
  latest.current.saved = saved;
  const show = (next: LayoutPreferences) => {
    latest.current.draft = next;
    setDraft(next);
  };
  const savedKey = JSON.stringify(saved);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the serialized key tracks the saved layouts.
  useEffect(() => {
    if (latest.current.writing === 0) show(latest.current.saved);
  }, [savedKey]);

  async function change(edit: (current: LayoutPreferences) => LayoutPreferences) {
    const next = edit(latest.current.draft);
    if (next === latest.current.draft) return;
    show(next);
    latest.current.writing += 1;
    const ok = await patch({ layout: next });
    latest.current.writing -= 1;
    if (!ok && latest.current.writing === 0) show(latest.current.saved);
  }
  return { draft, change };
}

interface RatioEdit {
  toggle: (kind: LayoutKind) => void;
  crop: (fitCrop: FitCropRatio) => void;
}

/**
 * The kit's Layout section, as OpusClip's: one row per output ratio with the layouts AI may use, each opening a
 * picker of layout thumbnails and, while Fit is selected, Fit's crop ratio. The last selected layout stays selected.
 */
export function LayoutSection({ layout, access }: { layout: LayoutPreferences; access: ProfileEditAccess }) {
  const { draft, change } = useLayoutDraft(layout);
  const editOf = (aspect: ClipAspectRatio): RatioEdit | null =>
    access.mode === "edit"
      ? {
          toggle: (kind) => void change((current) => toggleAllowedLayout(current, aspect, kind)),
          crop: (fitCrop) => void change((current) => withFitCrop(current, aspect, fitCrop)),
        }
      : null;
  return (
    <Panel title="Layout" action={<LockedEdit access={access} label="Edit" />}>
      <Text fontSize="13px" color="fg.muted" mt="-2">
        {LAYOUT_SECTION_COPY}
      </Text>
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} columnGap="3" rowGap="1" mx="-3">
        {RATIOS.map((aspect) => (
          <RatioRow key={aspect} aspect={aspect} preference={draft[aspect]} edit={editOf(aspect)} />
        ))}
      </Grid>
    </Panel>
  );
}

function RatioRow({ aspect, preference, edit }: { aspect: ClipAspectRatio; preference: LayoutPreference; edit: RatioEdit | null }) {
  const summary = layoutSummaryLabel(preference.layouts);
  const label = (
    <>
      <Box color="fg" display="inline-flex" flexShrink={0}>
        <RatioIcon aspect={aspect} />
      </Box>
      <Text as="span" w="10" flexShrink={0} fontSize="14px" fontWeight="500" fontVariantNumeric="tabular-nums">
        {aspect}
      </Text>
      <Text as="span" fontSize="14px" color="fg.muted" truncate>
        {summary}
      </Text>
    </>
  );
  if (!edit) {
    return (
      <Flex h="11" px="3" align="center" gap="2.5" minW="0" data-layout-ratio={aspect}>
        {label}
      </Flex>
    );
  }
  return (
    <Popover.Root positioning={{ placement: "bottom-start", gutter: 6 }} lazyMount unmountOnExit>
      <Popover.Trigger asChild>
        <chakra.button
          type="button"
          display="flex"
          alignItems="center"
          gap="2.5"
          h="11"
          px="3"
          minW="0"
          borderRadius="l2"
          cursor="pointer"
          textAlign="left"
          aria-label={`${aspect} layouts: ${summary}`}
          data-layout-ratio={aspect}
          transition="background 120ms ease"
          _hover={{ bg: "bg.soft" }}
          _expanded={{ bg: "bg.soft" }}
          _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid", outlineOffset: "-2px" }}
        >
          {label}
          <Box as="span" color="fg.muted" display="inline-flex" flexShrink={0}>
            <ChevronDown size={14} aria-hidden />
          </Box>
        </chakra.button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content w="max-content" maxW="calc(100vw - 24px)" p="4">
            <LayoutPicker aspect={aspect} preference={preference} edit={edit} />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** One ratio's picker: the layouts AI can use and, while Fit is one of them, Fit's crop ratio. */
export function LayoutPicker({ aspect, preference, edit }: { aspect: ClipAspectRatio; preference: LayoutPreference; edit: RatioEdit }) {
  const width = `${THUMB_WIDTH_PX[aspect]}px`;
  return (
    <Stack gap="5">
      <Stack gap="3">
        <HintLabel label="Layouts AI can use" hint={LAYOUTS_AI_CAN_USE_HINT} />
        <Flex role="group" aria-label="Layouts AI can use" gap="2.5" wrap="wrap" pt="0.5">
          {layoutKindsForAspect(aspect).map((kind) => (
            <Box key={kind} w={width}>
              <LayoutThumb kind={kind} label={LAYOUT_KIND_LABELS[kind]} aspect={aspect} selected={preference.layouts.includes(kind)} onToggle={() => edit.toggle(kind)} />
            </Box>
          ))}
        </Flex>
      </Stack>
      {preference.layouts.includes("fit") ? (
        <Stack gap="3">
          <HintLabel label="Fit layout: Crop ratio" hint={FIT_CROP_HINT} />
          <Flex role="radiogroup" aria-label="Fit layout: Crop ratio" gap="2.5" wrap="wrap" pt="0.5">
            {fitCropRatiosForAspect(aspect).map((crop) => (
              <Box key={crop} w={width}>
                <FitCropThumb crop={crop} label={FIT_CROP_RATIO_LABELS[crop]} aspect={aspect} selected={preference.fitCrop === crop} onSelect={() => edit.crop(crop)} />
              </Box>
            ))}
          </Flex>
        </Stack>
      ) : null}
    </Stack>
  );
}

function HintLabel({ label, hint }: { label: string; hint: string }) {
  return (
    <Flex align="center" gap="1.5">
      <Text fontSize="13px" fontWeight="500">
        {label}
      </Text>
      <Tooltip.Root openDelay={150} closeDelay={0} positioning={{ placement: "top" }}>
        <Tooltip.Trigger asChild>
          <Flex
            as="button"
            aria-label={hint}
            boxSize="5"
            align="center"
            justify="center"
            borderRadius="full"
            color="fg.subtle"
            cursor="help"
            _hover={{ color: "fg" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.solid" }}
          >
            <Info size={13} aria-hidden />
          </Flex>
        </Tooltip.Trigger>
        <Portal>
          <Tooltip.Positioner>
            <Tooltip.Content maxW="260px" bg="bg.muted" color="fg" borderRadius="l2" boxShadow="none" px="3" py="2" fontSize="12px" lineHeight="1.5">
              {hint}
            </Tooltip.Content>
          </Tooltip.Positioner>
        </Portal>
      </Tooltip.Root>
    </Flex>
  );
}

/** The output ratio as a small outlined frame, as OpusClip marks each row. */
const RATIO_FRAME: Record<ClipAspectRatio, { width: number; height: number }> = {
  "9:16": { width: 9, height: 14 },
  "16:9": { width: 15, height: 10 },
  "1:1": { width: 12, height: 12 },
  "4:5": { width: 11, height: 13.5 },
};

function RatioIcon({ aspect }: { aspect: ClipAspectRatio }) {
  const frame = RATIO_FRAME[aspect];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x={(16 - frame.width) / 2} y={(16 - frame.height) / 2} width={frame.width} height={frame.height} rx="2.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}
