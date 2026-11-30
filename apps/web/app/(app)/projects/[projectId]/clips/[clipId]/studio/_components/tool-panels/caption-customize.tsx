"use client";

import { useMemo, type ReactNode } from "react";
import { Box, Flex, Grid, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { AlignCenter, MoveDown, MoveUp, RotateCcw } from "lucide-react";
import {
  CAPTION_MOTIONS,
  CAPTION_POSITION_Y_DEFAULTS,
  captionBlockAnimation,
  captionBlockWordsPerCue,
  captionSceneDefaultPositionY,
  type CaptionAnimation,
  type CaptionDynamicStyle,
  type CaptionPreset,
  type CaptionShadow,
} from "@narriflow/validators";
import { useStudio } from "../studio-shell";
import { PANEL_PX, PanelSegmented, SectionLabel } from "./panel-ui";
import { ColorField } from "./color-field";
import { CaptionFontMenu } from "./caption-font-menu";
import { Chip, EffectRow, FieldRow, PanelSwitch, SoftGroup, SubRow, SwitchRow, ValueMenu, ValueSlider } from "./caption-controls";
import { EmphasisSection } from "./caption-emphasis";
import {
  DEFAULT_OUTLINE_WIDTH,
  RENDERED_GLOW_INTENSITY,
  captionColourValue,
  captionCustomizeLayout,
  captionEffectOn,
  captionEffectPatch,
  captionElementPatch,
  captionElementShown,
  captionEffectSwatch,
  captionFontPatch,
  captionFontRowValue,
  captionLookName,
  captionLookReset,
  captionPanelAnimations,
  captionPanelStyle,
  captionPositionReset,
  sceneOutlinePatch,
  sceneOutlineState,
  sceneShadowPatch,
  withLookOrigin,
  withSceneColour,
  type CaptionColourSlot,
  type CaptionCustomizeLayout,
  type CaptionEffectId,
  type SceneOutlineState,
  type SceneShadowState,
} from "./captions-panel-model";

// The Captions panel's Customize tab (caption-customize spec section 6): Text, Emphasis, Colors, Effects, Elements, Layout,
// Animation and Display, each showing only what the preset's kind (classic, Dynamic, Scene) draws. Supported effects that
// are off stay listed with their switch; their controls open underneath when on.

const ANIMATION_LABELS = Object.fromEntries(Object.entries(CAPTION_MOTIONS).map(([id, spec]) => [id, spec.label])) as Record<CaptionAnimation, string>;

const CLASSIC_CASES: { value: CaptionPreset["textTransform"]; label: string }[] = [
  { value: "uppercase", label: "AA" },
  { value: "lowercase", label: "aa" },
  { value: "capitalize", label: "Aa" },
  { value: "none", label: "None" },
];

/** A Scene Style's case: Auto is the template's own (`"none"`; the plan then leaves the words as transcribed for it to case). */
const SCENE_CASES: { value: CaptionPreset["textTransform"]; label: string }[] = [
  { value: "none", label: "Auto" },
  { value: "uppercase", label: "AA" },
  { value: "lowercase", label: "aa" },
  { value: "capitalize", label: "Aa" },
];

const SHADOW_STYLES: { value: Exclude<CaptionShadow, "none">; label: string }[] = [
  { value: "soft", label: "Soft" },
  { value: "hard", label: "Hard" },
  { value: "extrude", label: "3D" },
];

const POSITIONS = [
  { id: "top", label: "Top", icon: <MoveUp size={14} /> },
  { id: "center", label: "Center", icon: <AlignCenter size={14} /> },
  { id: "bottom", label: "Bottom", icon: <MoveDown size={14} /> },
] as const;

const SCENE_OUTLINE_STATES: { value: SceneOutlineState; label: string }[] = [
  { value: "template", label: "Template" },
  { value: "off", label: "Off" },
  { value: "custom", label: "Custom" },
];
const SCENE_SHADOW_STATES: { value: SceneShadowState; label: string }[] = [
  { value: "template", label: "Template" },
  { value: "none", label: "Off" },
  { value: "soft", label: "Soft" },
  { value: "hard", label: "Hard" },
  { value: "glow", label: "Glow" },
];

/** Every panel write: the look's origin is stamped first, so an edit keeps the card, the name and Reset. */
function useCaptionUpdate() {
  const { setCaptionPreset } = useStudio("setCaptionPreset");
  return (patch: Partial<CaptionPreset>, coalesceKey?: string) => setCaptionPreset((p) => ({ ...withLookOrigin(p), ...patch }), coalesceKey);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box>
      <SectionLabel>{title}</SectionLabel>
      {children}
    </Box>
  );
}

// ─── Header ──────────────────────────────────────────────────────────────────

/** The look's name, and Reset while the look differs from the preset it came from. */
export function CustomizeHeader() {
  const { captionPreset, setCaptionPreset } = useStudio("captionPreset", "setCaptionPreset");
  const name = captionLookName(captionPreset);
  const reset = useMemo(() => captionLookReset(captionPreset), [captionPreset]);
  return (
    <Flex align="center" justify="space-between" gap="3" minH="28px" px={PANEL_PX} pt="4">
      <Text fontSize="14px" fontWeight="500" color="studio.fg" truncate>
        {name}
      </Text>
      {reset ? (
        <Flex
          as="button"
          aria-label={`Reset to ${name}`}
          align="center"
          gap="6px"
          h="28px"
          px="10px"
          flexShrink={0}
          borderRadius="8px"
          bg="studio.subtle"
          color="studio.fg"
          fontSize="12px"
          fontWeight="500"
          cursor="pointer"
          transition="background 120ms ease"
          _hover={{ bg: "studio.surface" }}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
          onClick={() => setCaptionPreset((prev) => captionLookReset(prev) ?? prev)}
        >
          <RotateCcw size={13} aria-hidden />
          Reset
        </Flex>
      ) : null}
    </Flex>
  );
}

// ─── Sections ────────────────────────────────────────────────────────────────

export function CustomizeControls() {
  const { captionPreset } = useStudio("captionPreset");
  const { scene, dynamic, dynamicHidden, highlightColor, animation } = captionPreset;
  const layout = useMemo(
    () => captionCustomizeLayout({ scene, dynamic, dynamicHidden, highlightColor, animation }),
    [scene, dynamic, dynamicHidden, highlightColor, animation],
  );
  const style = useMemo(() => captionPanelStyle({ dynamic }), [dynamic]);
  return (
    <Stack gap="6" px={PANEL_PX} pt="1" pb="2">
      <TextSection layout={layout} />
      {layout.emphasis ? <EmphasisSection /> : null}
      <ColorsSection layout={layout} />
      {layout.effects.length > 0 ? <EffectsSection layout={layout} /> : null}
      {layout.elements.length > 0 ? <ElementsSection layout={layout} /> : null}
      <LayoutSection layout={layout} style={style} />
      {layout.animation ? <AnimationSection style={style} /> : null}
      <DisplaySection />
    </Stack>
  );
}

function TextSection({ layout }: { layout: CaptionCustomizeLayout }) {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  const cases = layout.caseChoice === "scene" ? SCENE_CASES : layout.caseChoice === "classic" ? CLASSIC_CASES : null;
  return (
    <Section title="Text">
      <Stack gap="1">
        {layout.fonts.map((row) => (
          <FieldRow key={row.id} label={row.label}>
            <CaptionFontMenu
              label={row.label}
              value={captionFontRowValue(captionPreset, row)}
              templateFace={row.templateFace}
              brand={row.brand}
              onChange={(choice) => update(captionFontPatch(captionPreset, row, choice))}
            />
          </FieldRow>
        ))}
        <FieldRow label="Size">
          <ValueSlider
            label="Size"
            value={captionPreset.fontSize}
            min={16}
            max={200}
            step={1}
            coalesceKey="caption-fontSize"
            onChange={(value, key) => update({ fontSize: value }, key)}
          />
        </FieldRow>
        {cases ? (
          <FieldRow label="Case">
            <PanelSegmented ariaLabel="Case" size="sm" value={captionPreset.textTransform} onChange={(textTransform) => update({ textTransform })} items={cases} />
          </FieldRow>
        ) : null}
        {layout.letterSpacing ? (
          <FieldRow label="Spacing">
            <ValueSlider
              label="Letter spacing"
              value={captionPreset.letterSpacing}
              min={-0.1}
              max={0.5}
              step={0.01}
              format={(value) => value.toFixed(2)}
              coalesceKey="caption-letterSpacing"
              onChange={(value, key) => update({ letterSpacing: Math.round(value * 100) / 100 }, key)}
            />
          </FieldRow>
        ) : null}
        {layout.emphasisSize ? (
          <FieldRow label="Emphasis size">
            <ValueSlider
              label="Emphasis size"
              value={captionPreset.emphasisScale ?? 1}
              min={0.7}
              max={1.4}
              step={0.05}
              format={(value) => `${value.toFixed(2)}×`}
              coalesceKey="caption-emphasisScale"
              onChange={(value, key) => update({ emphasisScale: Math.abs(value - 1) < 1e-6 ? undefined : value }, key)}
            />
          </FieldRow>
        ) : null}
      </Stack>
    </Section>
  );
}

function ColorsSection({ layout }: { layout: CaptionCustomizeLayout }) {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  const change = (slot: CaptionColourSlot, hex: string) =>
    slot.kind === "extra" ? update({ sceneColours: withSceneColour(captionPreset.sceneColours, slot.id, hex, slot.fallback) }) : update({ [slot.field]: hex });
  return (
    <Section title="Colors">
      {/* User caption colour values, literal by design */}
      <SoftGroup>
        {layout.colours.map((slot) => (
          <Flex key={slot.kind === "extra" ? `extra-${slot.id}` : slot.field} align="center" justify="space-between" gap="12px" minH="40px">
            <Text fontSize="13px" color="studio.fg" lineHeight="1.3">
              {slot.label}
            </Text>
            <ColorField compact label={slot.label} value={captionColourValue(captionPreset, slot)} onChange={(hex) => change(slot, hex)} />
          </Flex>
        ))}
      </SoftGroup>
    </Section>
  );
}

function EffectsSection({ layout }: { layout: CaptionCustomizeLayout }) {
  return (
    <Section title="Effects">
      <SoftGroup>
        {layout.effects.map((id) => (
          <Effect key={id} id={id} layout={layout} />
        ))}
      </SoftGroup>
    </Section>
  );
}

/** One effect row. A swatch shows only where its colour is not already a slot in Colors (the classic outline, Bulletin's plate shadow). */
function Effect({ id, layout }: { id: CaptionEffectId; layout: CaptionCustomizeLayout }) {
  const { captionPreset: p } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  const swatch = (label: string, value: string, onChange: (hex: string) => void) => <ColorField compact label={label} value={value} onChange={onChange} />;
  const outlineSwatch = captionEffectSwatch(layout, "outlineColor");
  const shadowSwatch = captionEffectSwatch(layout, "shadowColor");
  const toggle = (label: string, on: boolean, onChange: (on: boolean) => void) => <PanelSwitch label={label} checked={on} onChange={onChange} />;
  const glowIntensity = (
    <SubRow label="Intensity">
      <ValueSlider
        label="Glow intensity"
        value={p.glowIntensity ?? RENDERED_GLOW_INTENSITY}
        min={0}
        max={20}
        step={1}
        coalesceKey="caption-glowIntensity"
        onChange={(value, key) => update({ glowIntensity: value }, key)}
      />
    </SubRow>
  );

  switch (id) {
    case "outline": {
      const on = captionEffectOn(p, "outline");
      return (
        <EffectRow
          label="Outline"
          on={on}
          swatch={outlineSwatch ? swatch("Outline", p.outlineColor, (outlineColor) => update({ outlineColor })) : undefined}
          control={toggle("Outline", on, (next) => update(captionEffectPatch(p, "outline", next)))}
        >
          <SubRow label="Width">
            <ValueSlider label="Outline width" value={p.outlineWidth} min={1} max={16} step={1} coalesceKey="caption-outlineWidth" onChange={(value, key) => update({ outlineWidth: value }, key)} />
          </SubRow>
        </EffectRow>
      );
    }
    case "shadow": {
      const on = captionEffectOn(p, "shadow");
      return (
        <EffectRow
          label="Shadow"
          on={on}
          swatch={shadowSwatch ? swatch("Shadow", p.shadowColor, (shadowColor) => update({ shadowColor })) : undefined}
          control={toggle("Shadow", on, (next) => update(captionEffectPatch(p, "shadow", next)))}
        >
          <SubRow label="Style">
            <PanelSegmented ariaLabel="Shadow style" size="sm" value={p.shadow === "none" ? "soft" : p.shadow} onChange={(shadow) => update({ shadow })} items={SHADOW_STYLES} />
          </SubRow>
        </EffectRow>
      );
    }
    case "outerOutline": {
      const on = captionEffectOn(p, "outerOutline");
      return (
        <EffectRow
          label="Second outline"
          on={on}
          swatch={swatch("Second outline", p.outerOutlineColor ?? "#FFFFFF", (outerOutlineColor) => update({ outerOutlineColor }))}
          control={toggle("Second outline", on, (next) => update(captionEffectPatch(p, "outerOutline", next)))}
        >
          <SubRow label="Width">
            <ValueSlider
              label="Second outline width"
              value={p.outerOutlineWidth ?? 5}
              min={1}
              max={16}
              step={1}
              coalesceKey="caption-outerOutlineWidth"
              onChange={(value, key) => update({ outerOutlineWidth: value }, key)}
            />
          </SubRow>
        </EffectRow>
      );
    }
    case "backdrop": {
      const on = captionEffectOn(p, "backdrop");
      return (
        <EffectRow
          label="Backdrop"
          on={on}
          swatch={swatch("Backdrop", p.backgroundColor ?? "#000000", (backgroundColor) => update({ backgroundColor }))}
          control={toggle("Backdrop", on, (next) => update(captionEffectPatch(p, "backdrop", next)))}
        >
          <SubRow label="Opacity">
            <ValueSlider
              label="Backdrop opacity"
              value={p.backgroundOpacity ?? 0.6}
              min={0}
              max={1}
              step={0.05}
              format={(value) => value.toFixed(2)}
              coalesceKey="caption-backgroundOpacity"
              onChange={(value, key) => update({ backgroundOpacity: value }, key)}
            />
          </SubRow>
        </EffectRow>
      );
    }
    case "pill": {
      const on = captionEffectOn(p, "pill");
      return (
        <EffectRow
          label="Highlight pill"
          on={on}
          swatch={swatch("Highlight pill", p.highlightBoxColor ?? "#6C4DFF", (highlightBoxColor) => update({ highlightBoxColor }))}
          control={toggle("Highlight pill", on, (next) => update(captionEffectPatch(p, "pill", next)))}
        >
          <SubRow label="Opacity">
            <ValueSlider
              label="Highlight pill opacity"
              value={p.highlightBoxOpacity ?? 1}
              min={0}
              max={1}
              step={0.05}
              format={(value) => value.toFixed(2)}
              coalesceKey="caption-highlightBoxOpacity"
              onChange={(value, key) => update({ highlightBoxOpacity: value }, key)}
            />
          </SubRow>
        </EffectRow>
      );
    }
    case "glow": {
      const on = captionEffectOn(p, "glow");
      return (
        <EffectRow
          label="Glow"
          on={on}
          swatch={swatch("Glow", p.glowColor ?? "#FF2BD6", (glowColor) => update({ glowColor }))}
          control={toggle("Glow", on, (next) => update(captionEffectPatch(p, "glow", next)))}
        >
          {glowIntensity}
        </EffectRow>
      );
    }
    case "activeGlow": {
      const on = captionEffectOn(p, "activeGlow");
      return (
        <EffectRow
          label="Active-word glow"
          on={on}
          swatch={swatch("Active-word glow", p.highlightGlowColor ?? "#22E4FF", (highlightGlowColor) => update({ highlightGlowColor }))}
          control={toggle("Active-word glow", on, (next) => update(captionEffectPatch(p, "activeGlow", next)))}
        >
          {/* One intensity serves both glows; it sits under Glow while that one is on. */}
          {p.glowColor ? null : glowIntensity}
        </EffectRow>
      );
    }
    case "sceneOutline": {
      const state = sceneOutlineState(p);
      return (
        <EffectRow
          label="Outline"
          on={state === "custom"}
          swatch={outlineSwatch ? swatch("Outline", p.outlineColor, (outlineColor) => update({ outlineColor })) : undefined}
          control={<ValueMenu label="Outline" value={state} items={SCENE_OUTLINE_STATES} onChange={(next) => update(sceneOutlinePatch(p, layout, next))} />}
        >
          <SubRow label="Width">
            <ValueSlider
              label="Outline width"
              value={p.sceneOutlineWidth ?? DEFAULT_OUTLINE_WIDTH}
              min={1}
              max={16}
              step={1}
              coalesceKey="caption-sceneOutlineWidth"
              onChange={(value, key) => update({ sceneOutlineWidth: value }, key)}
            />
          </SubRow>
        </EffectRow>
      );
    }
    case "sceneShadow": {
      const state: SceneShadowState = p.sceneShadow ?? "template";
      return (
        <EffectRow
          label="Shadow"
          on={state !== "template" && state !== "none"}
          swatch={shadowSwatch ? swatch("Shadow", p.shadowColor, (shadowColor) => update({ shadowColor })) : undefined}
          control={<ValueMenu label="Shadow" value={state} items={SCENE_SHADOW_STATES} onChange={(next) => update(sceneShadowPatch(p, layout, next))} />}
        />
      );
    }
  }
}

function ElementsSection({ layout }: { layout: CaptionCustomizeLayout }) {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  return (
    <Section title="Elements">
      <SoftGroup>
        {layout.elements.map((element) => (
          <SwitchRow
            key={element.id}
            label={element.label}
            checked={captionElementShown(captionPreset, element.id)}
            onChange={(shown) => update(captionElementPatch(captionPreset, element.id, shown))}
          />
        ))}
      </SoftGroup>
    </Section>
  );
}

function LayoutSection({ layout, style }: { layout: CaptionCustomizeLayout; style: CaptionDynamicStyle | null }) {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  // A left-aligned style stores its block's left edge; its default is the style's guide.
  const defaultX = style?.align === "left" ? (style.leftGuidePct ?? 50) : 50;
  const positionY = captionPreset.positionY ?? (captionPreset.scene ? captionSceneDefaultPositionY(captionPreset.scene) : CAPTION_POSITION_Y_DEFAULTS[captionPreset.position]);
  const positionX = captionPreset.positionX ?? defaultX;
  const reset = captionPositionReset(captionPreset);
  const activePosition =
    POSITIONS.find((pos) => Math.abs(positionX - defaultX) < 5 && Math.abs(positionY - CAPTION_POSITION_Y_DEFAULTS[pos.id]) < 5)?.id ?? "custom";
  const words = layout.words && layout.words.max > layout.words.min ? layout.words : null;
  const counts = words ? Array.from({ length: words.max - words.min + 1 }, (_, index) => words.min + index) : [];
  const wordCount = words
    ? layout.kind === "dynamic"
      ? captionBlockWordsPerCue(captionPreset.wordsPerCue)
      : Math.min(words.max, Math.max(words.min, captionPreset.wordsPerCue))
    : 0;
  return (
    <Section title="Layout">
      <Stack gap="3">
        <Box>
          <PanelSegmented
            ariaLabel="Caption position"
            value={activePosition}
            onChange={(pos) => {
              // A Scene Style's own anchor line is its default; a chosen position is stored.
              if (pos !== "custom") update({ position: pos, positionX: undefined, positionY: captionPreset.scene ? CAPTION_POSITION_Y_DEFAULTS[pos] : undefined });
            }}
            items={POSITIONS.map((pos) => ({
              value: pos.id,
              label: (
                <>
                  {pos.icon}
                  {pos.label}
                </>
              ),
            }))}
          />
          {reset ? (
            <Flex gap="12px" mt="8px" align="center">
              <Text fontVariantNumeric="tabular-nums" fontSize="12px" color="studio.fgMuted">
                X: {positionX.toFixed(1)}%
              </Text>
              <Text fontVariantNumeric="tabular-nums" fontSize="12px" color="studio.fgMuted">
                Y: {positionY.toFixed(1)}%
              </Text>
              <Box as="button" ml="auto" fontSize="12px" color="studio.accentFg" cursor="pointer" onClick={() => update(reset)}>
                Reset
              </Box>
            </Flex>
          ) : null}
        </Box>
        {words ? (
          <FieldRow label="Words">
            <PanelSegmented
              ariaLabel="Words on screen"
              size="sm"
              value={String(wordCount)}
              onChange={(count) => update({ wordsPerCue: Number(count) })}
              items={counts.map((count) => ({
                value: String(count),
                label: (
                  <>
                    {count}
                    <VisuallyHidden>{` word${count === 1 ? "" : "s"} at a time`}</VisuallyHidden>
                  </>
                ),
              }))}
            />
          </FieldRow>
        ) : null}
        {layout.curve ? (
          <FieldRow label="Curve">
            {/* Positive arches the rows, negative bows them; 0 is straight and stored as unset. */}
            <ValueSlider
              label="Curve"
              value={captionPreset.curve ?? 0}
              min={-1}
              max={1}
              step={0.05}
              origin="center"
              format={(value) => (Math.abs(value) < 1e-6 ? "Off" : value.toFixed(2))}
              coalesceKey="caption-curve"
              onChange={(value, key) => update({ curve: Math.abs(value) < 1e-6 ? undefined : Math.round(value * 100) / 100 }, key)}
            />
          </FieldRow>
        ) : null}
      </Stack>
    </Section>
  );
}

function AnimationSection({ style }: { style: CaptionDynamicStyle | null }) {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  const options = captionPanelAnimations(style);
  // A block draws `captionBlockAnimation`: the style's default stands in for a motion it cannot use.
  const current = style ? captionBlockAnimation(captionPreset, style) : captionPreset.animation;
  return (
    <Section title="Animation">
      <Grid templateColumns="repeat(3, minmax(0, 1fr))" gap="6px">
        {options.map((id) => (
          <Chip fill key={id} active={current === id} onClick={() => update({ animation: id })}>
            {ANIMATION_LABELS[id]}
          </Chip>
        ))}
      </Grid>
    </Section>
  );
}

function DisplaySection() {
  const { captionPreset } = useStudio("captionPreset");
  const update = useCaptionUpdate();
  return (
    <Section title="Display">
      <SoftGroup>
        <SwitchRow label="Subtitles" checked={captionPreset.visible !== false} onChange={(visible) => update({ visible })} />
        <SwitchRow label="Punctuation" checked={captionPreset.punctuation !== false} onChange={(punctuation) => update({ punctuation })} />
      </SoftGroup>
    </Section>
  );
}
