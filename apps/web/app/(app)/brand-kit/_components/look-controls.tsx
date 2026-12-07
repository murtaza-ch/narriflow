"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { Palette } from "lucide-react";
import { ColorSwatchField } from "@narriflow/ui/components/color-swatch-field";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import { Slider } from "@narriflow/ui/components/slider";
import {
  CAPTION_MOTIONS,
  CAPTION_PICKER_FONT_NAMES,
  type CaptionAnimation,
  type CaptionFontName,
  type CaptionPreset,
  type CaptionShadow,
} from "@narriflow/validators";
import { ADD_FONTS_HREF } from "@/lib/brand-uploads";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { brandFontReference, useBrandFontLibrary } from "./brand-fonts";
import { withCaptionPosition, withLookColors, type LookInput } from "./look-draft";

const ANIMATION_OPTIONS = Object.entries(CAPTION_MOTIONS).map(([value, spec]) => ({
  label: spec.label,
  value: value as CaptionAnimation,
}));

const SHADOW_OPTIONS: { label: string; value: CaptionShadow }[] = [
  { label: "None", value: "none" },
  { label: "Soft", value: "soft" },
  { label: "Hard", value: "hard" },
  { label: "3D", value: "extrude" },
];

// Quick-pick swatches for caption colors — user color VALUES stay literal.
const QUICK_SWATCHES = ["#ffffff", "#000000", "#00ff88", "#ffd400", "#ff3355", "#4a5af0", "#00c2ff", "#ff8a00", "#b46bff", "#1db954", "#e5e5e5", "#101318"];

/** The brand's palette first, then the quick picks, each colour once. */
export function lookSwatches(palette: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  return [...palette, ...QUICK_SWATCHES].flatMap((color) => {
    if (!color || seen.has(color.toLowerCase())) return [];
    seen.add(color.toLowerCase());
    return [color];
  });
}

/**
 * A look's caption controls: font, animation, size, outline, position, shadow,
 * case and its two colours. The style editor page and the brand studio both
 * draw these; `palette` (the brand's colours) leads the swatches and
 * `preferredFontIds` (the brand's fonts) lead the fonts.
 */
export function LookControls({
  value,
  onChange,
  palette = [],
  preferredFontIds = [],
}: {
  value: LookInput;
  onChange: (next: LookInput) => void;
  palette?: readonly (string | null | undefined)[];
  preferredFontIds?: readonly string[];
}) {
  const preset = value.captionPreset;
  const updateCaption = (patch: Partial<CaptionPreset>) => onChange({ ...value, captionPreset: { ...preset, ...patch } });
  const swatches = lookSwatches(palette);
  const sliderValue = (next: number | number[], fallback: number) => (Array.isArray(next) ? (next[0] ?? fallback) : next);

  return (
    <Stack gap="5">
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="5">
        {/* A Scene Style's template draws its own faces, which the list below does not carry. */}
        {preset.scene ? null : <FontField preset={preset} preferredFontIds={preferredFontIds} onChange={(captionPreset) => onChange({ ...value, captionPreset })} />}
        <Select
          label="Animation"
          items={ANIMATION_OPTIONS}
          value={preset.animation}
          onValueChange={(next) => {
            if (next) updateCaption({ animation: next as CaptionAnimation });
          }}
        />
      </Grid>
      <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="5">
        <Slider label="Font size" showValueText min={16} max={200} value={preset.fontSize} onValueChange={(next) => updateCaption({ fontSize: sliderValue(next, 16) })} />
        <Slider label="Outline" showValueText min={0} max={16} value={preset.outlineWidth} onValueChange={(next) => updateCaption({ outlineWidth: sliderValue(next, 0) })} />
      </Grid>
      <Flex gap="5" wrap="wrap">
        <FieldGroup label="Position">
          <SegmentedControl
            aria-label="Caption position"
            items={[{ label: "Top", value: "top" }, { label: "Center", value: "center" }, { label: "Bottom", value: "bottom" }]}
            value={preset.position}
            onValueChange={(next) => onChange({ ...value, captionPreset: withCaptionPosition(preset, next as CaptionPreset["position"]) })}
          />
        </FieldGroup>
        <FieldGroup label="Shadow">
          <SegmentedControl aria-label="Caption shadow" items={SHADOW_OPTIONS} value={preset.shadow} onValueChange={(next) => updateCaption({ shadow: next as CaptionShadow })} />
        </FieldGroup>
        <FieldGroup label="Case">
          <SegmentedControl
            aria-label="Text transform"
            items={[{ label: "Aa", value: "none" }, { label: "AA", value: "uppercase" }, { label: "aa", value: "lowercase" }, { label: "Aa Bb", value: "capitalize" }]}
            value={preset.textTransform ?? "none"}
            onValueChange={(next) => updateCaption({ textTransform: next as NonNullable<CaptionPreset["textTransform"]> })}
          />
        </FieldGroup>
      </Flex>
      <Flex gap="5" wrap="wrap">
        <ColorSwatchField
          label="Text"
          value={value.primaryColor}
          swatches={swatches}
          onChange={(hex) => onChange(withLookColors(value, { primaryColor: hex.toUpperCase(), secondaryColor: value.secondaryColor }))}
        />
        <ColorSwatchField
          label="Highlight"
          value={value.secondaryColor}
          swatches={swatches}
          onChange={(hex) => onChange(withLookColors(value, { primaryColor: value.primaryColor, secondaryColor: hex.toUpperCase() }))}
        />
      </Flex>
    </Stack>
  );
}

function FieldGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack gap="1.5" align="flex-start">
      <Text fontSize="13px" fontWeight="500" color="fg">
        {label}
      </Text>
      {children}
    </Stack>
  );
}

const BUILT_IN = "builtin:";
const BRAND = "brand:";

/** One font picker: the brand's fonts first, then the other uploaded fonts, then the built-in faces. */
function FontField({ preset, preferredFontIds, onChange }: { preset: CaptionPreset; preferredFontIds: readonly string[]; onChange: (next: CaptionPreset) => void }) {
  const { fonts, requirement, upgrade } = useBrandFontLibrary();
  const usable = requirement ? [] : fonts.filter((font) => font.insertable !== false && font.accessUrl && font.face);
  const choices = [...usable.filter((font) => preferredFontIds.includes(font.id)), ...usable.filter((font) => !preferredFontIds.includes(font.id))];
  const current = preset.fontAsset ? fonts.find((font) => font.id === preset.fontAsset?.id && font.fingerprint === preset.fontAsset.fingerprint) : undefined;
  const retained = preset.fontAsset && !choices.some((font) => font.id === preset.fontAsset?.id);
  const items = [
    ...(retained && preset.fontAsset ? [{ label: `${current?.family ?? "Retained font"} · saved in this style`, value: `${BRAND}${preset.fontAsset.id}`, icon: <Palette size={13} /> }] : []),
    ...choices.map((font) => ({ label: `${font.family} · ${font.style}`, value: `${BRAND}${font.id}`, icon: <Palette size={13} /> })),
    ...CAPTION_PICKER_FONT_NAMES.map((name) => ({ label: name, value: `${BUILT_IN}${name}` })),
  ];
  return (
    <Stack gap="1.5">
      <Select
        label="Font"
        items={items}
        value={preset.fontAsset ? `${BRAND}${preset.fontAsset.id}` : `${BUILT_IN}${preset.fontName}`}
        onValueChange={(next) => {
          if (next.startsWith(BUILT_IN)) {
            onChange({ ...preset, fontName: next.slice(BUILT_IN.length) as CaptionFontName, fontAsset: null });
            return;
          }
          const font = choices.find((choice) => `${BRAND}${choice.id}` === next);
          if (font) onChange({ ...preset, fontName: "Montserrat", fontAsset: brandFontReference(font) });
        }}
      />
      {requirement ? (
        <PlanLimitNotice message={requirement} upgrade={upgrade} />
      ) : preset.fontAsset && !current?.accessUrl ? (
        <Text fontSize="12px" color="fg.muted">Font file unavailable. The built-in font is used in preview and export.</Text>
      ) : choices.length === 0 ? (
        <Text fontSize="12px" color="fg.muted">
          <Link href={ADD_FONTS_HREF}><Text as="span" color="fg" fontWeight="500" textDecoration="underline" textUnderlineOffset="3px">Upload a font</Text></Link> to use your own.
        </Text>
      ) : null}
    </Stack>
  );
}
