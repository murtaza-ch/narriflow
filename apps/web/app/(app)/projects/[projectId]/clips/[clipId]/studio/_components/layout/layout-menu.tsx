"use client";

import { useEffect, useRef, type ComponentType } from "react";
import { Box, Flex, Menu, Portal, Text } from "@chakra-ui/react";
import { Spinner } from "@narriflow/ui/components/spinner";
import { toaster } from "@narriflow/ui/components/toaster";
import {
  FIT_CROP_RATIO_LABELS,
  fitCropRatiosForAspect,
  LAYOUT_KIND_LABELS,
  type LayoutKind,
  layoutKindsForAspect,
  type StudioLayout,
  studioLayoutEqual,
} from "@narriflow/validators";
import {
  Cast,
  Check,
  ChevronDown,
  ChevronRight,
  Expand,
  Grid2x2,
  LayoutPanelTop,
  type LucideProps,
  PanelTop,
  Rows2,
  Shrink,
} from "lucide-react";
import { FitCropThumb } from "@/app/_components/layout-art";
import { useStudio } from "../studio-shell";
import { refusedEditToast } from "../edit-refusal";
import { PREVIEW_TOOLBAR_MENU, PREVIEW_TOOLBAR_MENU_ITEM, PREVIEW_TOOLBAR_PILL } from "../preview-toolbar";
import {
  applySceneLayout,
  canChangeSceneLayout,
  layoutSceneAt,
  layoutTriggerLabel,
  setFitCrop,
  toggleAllowedLayout,
  type LayoutTrack,
} from "./layout-menu-model";

/** A line icon per layout, drawn the way the layout composes the frame (as OpusClip's menu does). */
export const LAYOUT_KIND_ICONS: Record<LayoutKind, ComponentType<LucideProps>> = {
  fill: Expand,
  fit: Shrink,
  split: Rows2,
  three: LayoutPanelTop,
  four: Grid2x2,
  screenshare: Cast,
  gameplay: PanelTop,
};

export const LAYOUT_RESET_NOTE = "Note that your modified layouts have been reset.";
const SCENE_HINT = "Change the layout for the selected scene";

/**
 * The controls bar's "Layout: X" menu (spec "Studio Layout menu"): Current layout changes the scene at the
 * playhead; Global layout settings picks the layouts AI may use for this ratio and, while Fit is one of them,
 * Fit's crop ratio. Changing the global set resets the ratio's scene edits in one undoable step.
 */
export function LayoutMenu({ track, timeSec }: { track: LayoutTrack | null; timeSec: number }) {
  const { studioEdits, setStudioEdits, handleUndo } = useStudio("studioEdits", "setStudioEdits", "handleUndo");
  const latestLayout = useRef(studioEdits.layout);
  useEffect(() => {
    latestLayout.current = studioEdits.layout;
  }, [studioEdits.layout]);

  if (!track) return null;
  const { aspect, evidenceStatus } = track;
  const scene = layoutSceneAt(track.scenes, timeSec);
  const preference = studioEdits.layout.preferences[aspect];
  const currentKind = scene?.layout?.kind ?? null;
  const TriggerIcon = currentKind ? LAYOUT_KIND_ICONS[currentKind] : Expand;

  const write = (layout: StudioLayout) => {
    const receipt = setStudioEdits((prev) => ({ ...prev, layout }));
    if (!receipt.accepted) {
      toaster.create({ type: "error", ...refusedEditToast(receipt) });
      return false;
    }
    return true;
  };

  const pickSceneLayout = (kind: LayoutKind) => {
    if (!scene) return;
    const next = applySceneLayout(studioEdits.layout, aspect, scene, kind, crypto.randomUUID());
    if (next === "limit") {
      toaster.create({
        type: "error",
        title: "Too many changed scenes",
        description: "Reset some scenes through Global layout settings, then try again.",
      });
      return;
    }
    if (next) write(next);
  };

  const toggleGlobal = (kind: LayoutKind) => {
    const result = toggleAllowedLayout(studioEdits.layout, aspect, kind);
    if (!result || !write(result.layout) || !result.reset) return;
    toaster.create({
      type: "info",
      duration: 8000,
      title: LAYOUT_RESET_NOTE,
      action: {
        label: "Undo",
        // Undo only while the reset is still the latest edit, so it never undoes something newer.
        onClick: () => {
          if (studioLayoutEqual(latestLayout.current, result.layout)) handleUndo();
        },
      },
    });
  };

  const pickFitCrop = (crop: (typeof preference)["fitCrop"]) => {
    const next = setFitCrop(studioEdits.layout, aspect, crop);
    if (next) write(next);
  };

  const label = layoutTriggerLabel(scene, evidenceStatus);
  const changeable = canChangeSceneLayout(scene, evidenceStatus);

  return (
    <Menu.Root
      positioning={{ placement: "bottom" }}
      onSelect={({ value }) => {
        if (value.startsWith("scene:")) pickSceneLayout(value.slice("scene:".length) as LayoutKind);
      }}
    >
      <Menu.Trigger asChild>
        <Flex as="button" {...PREVIEW_TOOLBAR_PILL} aria-label={`${label}. ${SCENE_HINT}`} title={SCENE_HINT} data-layout-trigger="">
          {evidenceStatus === "pending" ? <Spinner size="xs" color="studio.fgMuted" /> : <TriggerIcon size={15} />}
          {label}
          <ChevronDown size={12} />
        </Flex>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content {...PREVIEW_TOOLBAR_MENU} minW="240px">
            <Menu.Root
              positioning={{ placement: "right-start", gutter: 6 }}
              onSelect={({ value }) => {
                if (value.startsWith("allow:")) toggleGlobal(value.slice("allow:".length) as LayoutKind);
              }}
            >
              <Menu.TriggerItem {...PREVIEW_TOOLBAR_MENU_ITEM} bg="studio.raised" fontWeight="500">
                <Text flex="1" fontSize="14px">
                  Global layout settings
                </Text>
                <Box color="studio.fgMuted">
                  <ChevronRight size={14} />
                </Box>
              </Menu.TriggerItem>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content {...PREVIEW_TOOLBAR_MENU} minW="220px">
                    <Menu.ItemGroup>
                      <Menu.ItemGroupLabel px="2.5" pt="1.5" pb="1" fontSize="12px" fontWeight="500" color="studio.fgMuted">
                        Layouts AI can use
                      </Menu.ItemGroupLabel>
                      {layoutKindsForAspect(aspect).map((kind) => {
                        const Icon = LAYOUT_KIND_ICONS[kind];
                        const checked = preference.layouts.includes(kind);
                        return (
                          <Menu.Item
                            key={kind}
                            value={`allow:${kind}`}
                            closeOnSelect={false}
                            role="menuitemcheckbox"
                            aria-checked={checked}
                            {...PREVIEW_TOOLBAR_MENU_ITEM}
                          >
                            <Box color="studio.fgMuted">
                              <Icon size={15} />
                            </Box>
                            <Text flex="1" fontSize="14px">
                              {LAYOUT_KIND_LABELS[kind]}
                            </Text>
                            <Box w="16px" color="studio.accentFg">
                              {checked ? <Check size={16} /> : null}
                            </Box>
                          </Menu.Item>
                        );
                      })}
                    </Menu.ItemGroup>
                    {preference.layouts.includes("fit") ? (
                      <>
                        <Box h="2" aria-hidden />
                        <Box px="2.5" pt="1" pb="2">
                          <Text fontSize="12px" fontWeight="500" color="studio.fgMuted" mb="2">
                            Fit layout: Crop ratio
                          </Text>
                          <Flex role="radiogroup" aria-label="Fit layout: Crop ratio" gap="2.5" color="studio.fg" fontSize="12px">
                            {fitCropRatiosForAspect(aspect).map((crop) => (
                              <Box key={crop} w="44px">
                                <FitCropThumb
                                  crop={crop}
                                  label={FIT_CROP_RATIO_LABELS[crop]}
                                  aspect={aspect}
                                  selected={preference.fitCrop === crop}
                                  onSelect={() => pickFitCrop(crop)}
                                />
                              </Box>
                            ))}
                          </Flex>
                        </Box>
                      </>
                    ) : null}
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
            <Box h="2" aria-hidden />
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel px="2.5" pt="1.5" pb="1" fontSize="12px" fontWeight="500" color="studio.fgMuted">
                Current layout
              </Menu.ItemGroupLabel>
              {changeable ? (
                layoutKindsForAspect(aspect).map((kind) => {
                  const Icon = LAYOUT_KIND_ICONS[kind];
                  const current = kind === currentKind;
                  return (
                    <Menu.Item
                      key={kind}
                      value={`scene:${kind}`}
                      role="menuitemradio"
                      aria-checked={current}
                      {...PREVIEW_TOOLBAR_MENU_ITEM}
                      bg={current ? "studio.raised" : "transparent"}
                    >
                      <Box color="studio.fgMuted">
                        <Icon size={15} />
                      </Box>
                      <Text flex="1" fontSize="14px">
                        {LAYOUT_KIND_LABELS[kind]}
                      </Text>
                      <Box w="16px" color="studio.accentFg">
                        {current ? <Check size={16} /> : null}
                      </Box>
                    </Menu.Item>
                  );
                })
              ) : (
                <Text px="2.5" pb="2" pt="0.5" maxW="240px" fontSize="13px" color="studio.fgSubtle">
                  {evidenceStatus === "pending"
                    ? "Finding the best layout for each scene. You can pick one once this finishes."
                    : "Move the playhead onto your video to change its layout."}
                </Text>
              )}
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
