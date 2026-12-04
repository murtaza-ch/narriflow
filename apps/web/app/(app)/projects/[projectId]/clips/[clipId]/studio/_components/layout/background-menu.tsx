"use client";

import { useEffect, useState } from "react";
import { Box, Flex, Input, Menu, Popover, Portal, Slider, Text } from "@chakra-ui/react";
import { toaster } from "@narriflow/ui/components/toaster";
import { LAYOUT_KIND_LABELS, STUDIO_BACKGROUND_STYLES, type StudioBackground } from "@narriflow/validators";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Link2, Wallpaper } from "lucide-react";
import { useStudio } from "../studio-shell";
import { refusedEditToast } from "../edit-refusal";
import { PREVIEW_TOOLBAR_MENU, PREVIEW_TOOLBAR_MENU_ITEM, PREVIEW_TOOLBAR_PILL } from "../preview-toolbar";
import { ColorField } from "../tool-panels/color-field";
import { softButtonProps, softFocusWithin, studioSliderCss } from "../tool-panels/panel-ui";
import {
  BACKGROUND_STYLE_LABELS,
  type BackgroundStyle,
  CORNER_MAX_PCT,
  DEFAULT_BACKGROUND_COLOR,
  isHttpUrl,
  PADDING_MAX_PCT,
  setTileStyle,
  tileStyleOf,
} from "./background-menu-model";
import { canChangeSceneLayout, layoutSceneAt, type LayoutTrack } from "./layout-menu-model";

const GROUP_LABEL = { px: "2.5", pt: "1.5", pb: "1", fontSize: "12px", fontWeight: "500", color: "studio.fgMuted" } as const;

/**
 * The controls bar's Background menu (spec deviation 2): the clip-wide background style (Blur, None, Color,
 * Image) and, for the layout of the scene at the playhead, Corner and Padding. Corner and padding are kept
 * per layout kind, so they apply to every scene with that layout (OpusClip's "Apply to all same layout").
 */
export function BackgroundMenu({
  track,
  timeSec,
  backgroundVisible,
}: {
  track: LayoutTrack | null;
  timeSec: number;
  /** Whether the scene at the playhead draws the background (Fit, or tiles with corner or padding). */
  backgroundVisible: boolean;
}) {
  const { studioEdits, setStudioEdits, endCoalesce } = useStudio("studioEdits", "setStudioEdits", "endCoalesce");
  const background = studioEdits.background;
  const scene = track ? layoutSceneAt(track.scenes, timeSec) : null;
  const kind = track && canChangeSceneLayout(scene, track.evidenceStatus, track.aspect) ? (scene?.layout?.kind ?? null) : null;
  const tile = kind ? tileStyleOf(background, kind) : null;

  const write = (update: (previous: StudioBackground) => StudioBackground, coalesceKey?: string) => {
    const receipt = setStudioEdits(
      (previous) => ({ ...previous, background: update(previous.background) }),
      coalesceKey,
    );
    if (!receipt.accepted) toaster.create({ type: "error", ...refusedEditToast(receipt) });
  };

  return (
    <Popover.Root positioning={{ placement: "bottom", gutter: 6 }}>
      <Popover.Trigger asChild>
        <Flex as="button" {...PREVIEW_TOOLBAR_PILL} aria-label="Background" title="Background" data-background-trigger="">
          <Wallpaper size={15} />
          Background
          <ChevronDown size={12} />
        </Flex>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content {...PREVIEW_TOOLBAR_MENU} w="260px" color="studio.fg">
            <Text {...GROUP_LABEL}>Background style</Text>
            <StyleSubmenu
              value={background.style}
              onChange={(style) => {
                if (style !== background.style) write((previous) => ({ ...previous, style }));
              }}
            />
            {background.style === "blur" ? (
              <SliderRow
                label="Amount"
                value={background.blur}
                max={100}
                format={(value) => `${value}`}
                onChange={(blur) => write((previous) => ({ ...previous, blur }), "background-blur")}
                onEnd={endCoalesce}
              />
            ) : null}
            {background.style === "color" ? (
              <Flex align="center" gap="3" px="2.5" h="44px">
                <Text fontSize="14px" flex="1">
                  Color
                </Text>
                <ColorField
                  compact
                  label="Background"
                  value={background.color ?? DEFAULT_BACKGROUND_COLOR}
                  onChange={(color) => write((previous) => ({ ...previous, color: color.toUpperCase() }), "background-color")}
                  onChangeEnd={endCoalesce}
                />
              </Flex>
            ) : null}
            {background.style === "image" ? (
              <ImageUrlField
                value={background.imageUrl}
                onApply={(imageUrl) => write((previous) => ({ ...previous, imageUrl }))}
              />
            ) : null}
            {backgroundVisible ? null : (
              <Text px="2.5" pt="1" pb="1.5" fontSize="12px" lineHeight="1.5" color="studio.fgSubtle">
                Shows behind Fit scenes, and around tiles with a corner or padding.
              </Text>
            )}

            <Box h="2" aria-hidden />
            <Text {...GROUP_LABEL}>Adjust settings</Text>
            {kind && tile ? (
              <>
                <SliderRow
                  label="Corner"
                  value={tile.cornerPct}
                  max={CORNER_MAX_PCT}
                  format={(value) => `${value}`}
                  onChange={(cornerPct) =>
                    write((previous) => setTileStyle(previous, kind, { cornerPct }), `background-corner:${kind}`)
                  }
                  onEnd={endCoalesce}
                />
                <SliderRow
                  label="Padding"
                  value={tile.paddingPct}
                  max={PADDING_MAX_PCT}
                  format={(value) => `${value}%`}
                  onChange={(paddingPct) =>
                    write((previous) => setTileStyle(previous, kind, { paddingPct }), `background-padding:${kind}`)
                  }
                  onEnd={endCoalesce}
                />
                <Flex align="center" gap="2" px="2.5" pt="1" pb="1.5">
                  <Text flex="1" fontSize="12px" color="studio.fgSubtle">
                    Applies to all {LAYOUT_KIND_LABELS[kind]} scenes
                  </Text>
                  {tile.cornerPct > 0 || tile.paddingPct > 0 ? (
                    <Box
                      as="button"
                      {...softButtonProps}
                      px="2.5"
                      h="28px"
                      fontSize="12px"
                      cursor="pointer"
                      onClick={() => write((previous) => setTileStyle(previous, kind, { cornerPct: 0, paddingPct: 0 }))}
                    >
                      Reset
                    </Box>
                  ) : null}
                </Flex>
              </>
            ) : (
              <Text px="2.5" pb="2" pt="0.5" fontSize="13px" lineHeight="1.5" color="studio.fgSubtle">
                {track?.evidenceStatus === "pending"
                  ? "Finding the layout of each scene. You can adjust corner and padding once this finishes."
                  : "Move the playhead onto your video to adjust its corner and padding."}
              </Text>
            )}
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** "Blur ›" row that opens the style list to its right, as OpusClip's does. */
function StyleSubmenu({ value, onChange }: { value: BackgroundStyle; onChange: (style: BackgroundStyle) => void }) {
  return (
    <Menu.Root
      positioning={{ placement: "right-start", gutter: 10 }}
      onSelect={({ value: selected }) => onChange(selected as BackgroundStyle)}
    >
      <Menu.Trigger asChild>
        <Flex as="button" w="full" {...PREVIEW_TOOLBAR_MENU_ITEM} align="center" aria-label={`Background style: ${BACKGROUND_STYLE_LABELS[value]}`}>
          <Text flex="1" textAlign="start" fontSize="14px">
            {BACKGROUND_STYLE_LABELS[value]}
          </Text>
          <Box color="studio.fgMuted">
            <ChevronRight size={14} />
          </Box>
        </Flex>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content {...PREVIEW_TOOLBAR_MENU} minW="160px">
            {STUDIO_BACKGROUND_STYLES.map((style) => (
              <Menu.Item
                key={style}
                value={style}
                role="menuitemradio"
                aria-checked={style === value}
                {...PREVIEW_TOOLBAR_MENU_ITEM}
              >
                <Text flex="1" fontSize="14px">
                  {BACKGROUND_STYLE_LABELS[style]}
                </Text>
                <Box w="16px" color="studio.accentFg">
                  {style === value ? <Check size={16} /> : null}
                </Box>
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function SliderRow({
  label,
  value,
  max,
  format,
  onChange,
  onEnd,
}: {
  label: string;
  value: number;
  max: number;
  format: (value: number) => string;
  onChange: (value: number) => void;
  onEnd: () => void;
}) {
  return (
    <Flex align="center" gap="3" px="2.5" h="40px">
      <Text fontSize="14px" w="64px" flexShrink={0}>
        {label}
      </Text>
      <Slider.Root
        aria-label={[label]}
        value={[value]}
        min={0}
        max={max}
        step={1}
        onValueChange={(event) => onChange(event.value[0] ?? value)}
        onValueChangeEnd={onEnd}
        size="sm"
        css={studioSliderCss}
        flex="1"
      >
        <Slider.Control>
          <Slider.Track>
            <Slider.Range />
          </Slider.Track>
          <Slider.Thumbs />
        </Slider.Control>
      </Slider.Root>
      <Text fontSize="12px" w="32px" textAlign="right" color="studio.fgMuted" fontVariantNumeric="tabular-nums">
        {format(value)}
      </Text>
    </Flex>
  );
}

/** The background image URL, applied on Enter or Apply; only http(s) URLs are accepted (as at render time). */
function ImageUrlField({ value, onApply }: { value: string | null; onApply: (url: string | null) => void }) {
  const [draft, setDraft] = useState(value ?? "");
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(value ?? "");
    setInvalid(false);
  }, [value]);

  const apply = () => {
    const trimmed = draft.trim();
    if (trimmed && !isHttpUrl(trimmed)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if ((trimmed || null) !== value) onApply(trimmed || null);
  };

  return (
    <Box px="2.5" pt="1" pb="1.5">
      <Flex
        align="center"
        gap="2"
        ps="10px"
        pe="1"
        h="36px"
        borderRadius="10px"
        bg="studio.subtle"
        borderWidth={invalid ? "1px" : "0"}
        borderColor="studio.dangerBorder"
        _focusWithin={invalid ? undefined : softFocusWithin}
      >
        <Box color="studio.fgSubtle" flexShrink={0}>
          <Link2 size={13} />
        </Box>
        <Input
          aria-label="Background image URL"
          placeholder="https://example.com/background.jpg"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") apply();
          }}
          size="sm"
          flex="1"
          minW="0"
          px="0"
          fontSize="13px"
          color="studio.fg"
          css={{ border: "none", outline: "none", background: "transparent", boxShadow: "none" }}
        />
        <Box as="button" {...softButtonProps} px="2.5" h="28px" fontSize="12px" cursor="pointer" flexShrink={0} onClick={apply}>
          Apply
        </Box>
      </Flex>
      {invalid ? (
        <Flex align="center" gap="5px" mt="1.5" color="studio.danger">
          <AlertTriangle size={12} />
          <Text fontSize="12px">Enter a valid http(s) image URL.</Text>
        </Flex>
      ) : null}
    </Box>
  );
}
