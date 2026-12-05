"use client";

import { useEffect, useState } from "react";
import { Box, Flex, Input, Menu, Popover, Portal, Slider, Text } from "@chakra-ui/react";
import { toaster } from "@narriflow/ui/components/toaster";
import { type BackgroundLook, STUDIO_BACKGROUND_STYLES, type StudioBackground } from "@narriflow/validators";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Link2, Wallpaper } from "lucide-react";
import { useStudio } from "../studio-shell";
import { refusedEditToast } from "../edit-refusal";
import { PREVIEW_TOOLBAR_MENU, PREVIEW_TOOLBAR_MENU_ITEM, PREVIEW_TOOLBAR_PILL } from "../preview-toolbar";
import { ColorField } from "../tool-panels/color-field";
import { softButtonProps, softFocusWithin, studioSliderCss } from "../tool-panels/panel-ui";
import {
  applyLookToSameLayout,
  BACKGROUND_STYLE_LABELS,
  type BackgroundEditResult,
  backgroundButtonStates,
  type BackgroundStyle,
  BLUR_MAX,
  CORNER_MAX_PCT,
  DEFAULT_BACKGROUND_COLOR,
  isEditableScene,
  isHttpUrl,
  PADDING_MAX_PCT,
  resetSameLayout,
  sceneLook,
  setSceneLook,
} from "./background-menu-model";
import { layoutSceneAt, type LayoutTrack } from "./layout-menu-model";

const GROUP_LABEL = { px: "2.5", pt: "1.5", pb: "1", fontSize: "12px", fontWeight: "500", color: "studio.fgMuted" } as const;

/**
 * The controls bar's Background menu: the look of the scene at the playhead (style, amount or colour, corner and
 * padding), as OpusClip's panel edits it. "Apply to all same layout" copies that look to every scene with the same
 * layout and "Reset all same layout" returns those scenes to the default. Every change is one `setStudioEdits`, so
 * undo and redo need nothing more.
 */
export function BackgroundMenu({ track, timeSec }: { track: LayoutTrack | null; timeSec: number }) {
  const { studioEdits, setStudioEdits, endCoalesce } = useStudio("studioEdits", "setStudioEdits", "endCoalesce");
  const background = studioEdits.background;
  const scene = track ? layoutSceneAt(track.scenes, timeSec) : null;
  const aspect = track?.aspect ?? null;
  const editable = Boolean(track && aspect && isEditableScene(scene));
  const look = sceneLook(background, aspect ?? "9:16", editable ? scene : null);
  const buttons = track && aspect ? backgroundButtonStates(background, aspect, track.scenes, scene) : { canApply: false, canReset: false };

  const commit = (next: (previous: StudioBackground) => BackgroundEditResult, coalesceKey?: string) => {
    let limited = false;
    const receipt = setStudioEdits((previous) => {
      const result = next(previous.background);
      if (result === "limit") limited = true;
      return result && result !== "limit" ? { ...previous, background: result } : previous;
    }, coalesceKey);
    if (!receipt.accepted) toaster.create({ type: "error", ...refusedEditToast(receipt) });
    else if (limited) {
      toaster.create({ type: "error", title: "Too many changed scenes", description: "Reset some scenes, then try again." });
    }
  };
  const setLook = (patch: Partial<BackgroundLook>, coalesceKey?: string) => {
    if (!track || !aspect) return;
    commit((previous) => setSceneLook(previous, aspect, track.scenes, scene, patch, () => crypto.randomUUID()), coalesceKey);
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
            <BackgroundPanel
              look={look}
              imageUrl={background.imageUrl}
              editable={editable}
              canApply={buttons.canApply}
              canReset={buttons.canReset}
              onLook={setLook}
              onImageUrl={(imageUrl) => commit((previous) => ({ ...previous, imageUrl }))}
              onEnd={endCoalesce}
              onApply={() =>
                track && aspect && commit((previous) => applyLookToSameLayout(previous, aspect, track.scenes, scene, () => crypto.randomUUID()))
              }
              onReset={() => track && aspect && commit((previous) => resetSameLayout(previous, aspect, track.scenes, scene, () => crypto.randomUUID()))}
            />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** The panel's rows, with no state of its own. Without an editable scene every control is disabled and shows the default. */
export function BackgroundPanel({
  look,
  imageUrl,
  editable,
  canApply,
  canReset,
  onLook,
  onImageUrl,
  onEnd,
  onApply,
  onReset,
}: {
  look: BackgroundLook;
  imageUrl: string | null;
  editable: boolean;
  canApply: boolean;
  canReset: boolean;
  onLook: (patch: Partial<BackgroundLook>, coalesceKey?: string) => void;
  onImageUrl: (url: string | null) => void;
  onEnd: () => void;
  onApply: () => void;
  onReset: () => void;
}) {
  return (
    <>
      <Text {...GROUP_LABEL}>Background style</Text>
      <Box opacity={editable ? 1 : 0.45} pointerEvents={editable ? undefined : "none"} aria-disabled={!editable}>
        <StyleSubmenu
          value={look.style}
          disabled={!editable}
          onChange={(style) => {
            if (style !== look.style) onLook({ style });
          }}
        />
        {look.style === "blur" ? (
          <SliderRow
            label="Amount"
            value={look.blur}
            max={BLUR_MAX}
            disabled={!editable}
            onChange={(blur) => onLook({ blur }, "background-blur")}
            onEnd={onEnd}
          />
        ) : null}
        {look.style === "color" ? (
          <Flex align="center" gap="3" px="2.5" h="44px">
            <Text fontSize="14px" flex="1">
              Select color
            </Text>
            <ColorField
              compact
              label="Background"
              value={look.color ?? DEFAULT_BACKGROUND_COLOR}
              onChange={(color) => onLook({ color: color.toUpperCase() }, "background-color")}
              onChangeEnd={onEnd}
            />
          </Flex>
        ) : null}
        {look.style === "image" ? <ImageUrlField value={imageUrl} onApply={onImageUrl} /> : null}

        <Box h="2" aria-hidden />
        <Text {...GROUP_LABEL}>Adjust settings</Text>
        <SliderRow
          label="Corner"
          value={look.cornerPct}
          max={CORNER_MAX_PCT}
          disabled={!editable}
          onChange={(cornerPct) => onLook({ cornerPct }, "background-corner")}
          onEnd={onEnd}
        />
        <SliderRow
          label="Padding"
          value={look.paddingPct}
          max={PADDING_MAX_PCT}
          disabled={!editable}
          onChange={(paddingPct) => onLook({ paddingPct }, "background-padding")}
          onEnd={onEnd}
        />
      </Box>
      <Flex direction="column" gap="2" px="2.5" pt="3" pb="1.5">
        <ActionButton primary disabled={!canApply} onClick={onApply} data-background-apply="">
          Apply to all same layout
        </ActionButton>
        <ActionButton disabled={!canReset} onClick={onReset} data-background-reset="">
          Reset all same layout
        </ActionButton>
      </Flex>
    </>
  );
}

/** The native `disabled` attribute, which a Chakra `as="button"` flex does not type. */
const nativeDisabled = (disabled: boolean) => ({ disabled });

/** A full-width panel button: the Studio's inverse fill for the primary, a soft fill for the other. No border. */
function ActionButton({
  primary,
  disabled,
  onClick,
  children,
  ...rest
}: {
  primary?: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
} & Record<`data-${string}`, string>) {
  return (
    <Flex
      as="button"
      {...rest}
      w="full"
      h="36px"
      align="center"
      justify="center"
      borderRadius="8px"
      border="none"
      fontSize="14px"
      fontWeight="500"
      bg={primary ? "studio.fg" : "studio.raised"}
      color={primary ? "studio.canvas" : "studio.fg"}
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      transition="opacity 120ms ease, background 120ms ease"
      _hover={disabled ? undefined : primary ? { opacity: 0.9 } : { bg: "studio.borderStrong" }}
      {...nativeDisabled(disabled)}
      aria-disabled={disabled}
      onClick={disabled ? undefined : onClick}
    >
      {children}
    </Flex>
  );
}

/** "Blur ›" row that opens the style list to its right, as OpusClip's does. */
function StyleSubmenu({ value, disabled, onChange }: { value: BackgroundStyle; disabled: boolean; onChange: (style: BackgroundStyle) => void }) {
  return (
    <Menu.Root
      positioning={{ placement: "right-start", gutter: 10 }}
      onSelect={({ value: selected }) => onChange(selected as BackgroundStyle)}
    >
      <Menu.Trigger asChild>
        <Flex as="button" w="full" {...PREVIEW_TOOLBAR_MENU_ITEM} align="center" {...nativeDisabled(disabled)} aria-label={`Background style: ${BACKGROUND_STYLE_LABELS[value]}`}>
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
  disabled,
  onChange,
  onEnd,
}: {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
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
        disabled={disabled}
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
