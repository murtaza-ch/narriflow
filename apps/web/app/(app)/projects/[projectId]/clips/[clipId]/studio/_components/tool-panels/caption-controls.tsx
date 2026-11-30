"use client";

import type { ReactNode } from "react";
import { Box, Flex, Menu, Portal, Slider, Stack, Text } from "@chakra-ui/react";
import { Check, ChevronDown } from "lucide-react";
import { useStudio } from "../studio-shell";
import { chipProps, studioSliderCss } from "./panel-ui";

/**
 * The rows the Captions panel's Customize tab is built from: a labelled row, a switch, a slider with its value, an effect
 * row whose controls open underneath while it is on, and a compact value menu. Studio tokens only; no borders or shadows.
 */

/** Width of the label column in a row, so controls line up down the panel. */
const LABEL_W = "92px";

/** A label and its control on one 40 px row; `stacked` puts a wide control (a segmented switch, chips) under the label. */
export function FieldRow({ label, children, stacked = false }: { label: string; children: ReactNode; stacked?: boolean }) {
  if (stacked) {
    return (
      <Stack gap="8px">
        <Text fontSize="13px" color="studio.fg">
          {label}
        </Text>
        {children}
      </Stack>
    );
  }
  return (
    <Flex align="center" gap="12px" minH="40px">
      <Text fontSize="13px" color="studio.fg" w={LABEL_W} flexShrink={0} truncate>
        {label}
      </Text>
      <Box flex="1" minW="0">
        {children}
      </Box>
    </Flex>
  );
}

/** A soft group of rows (effects, elements, display). */
export function SoftGroup({ children }: { children: ReactNode }) {
  return (
    <Stack gap="0" px="14px" py="4px" bg="studio.subtle" borderRadius="12px">
      {children}
    </Stack>
  );
}

/** An on/off switch; the accent marks it on. */
export function PanelSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Box
      as="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      position="relative"
      flexShrink={0}
      w="34px"
      h="20px"
      p="0"
      borderRadius="full"
      border="none"
      bg={checked ? "studio.accent" : "studio.raised"}
      cursor="pointer"
      transition="background 120ms ease"
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
      onClick={() => onChange(!checked)}
    >
      <Box
        position="absolute"
        top="2px"
        left="2px"
        boxSize="16px"
        borderRadius="full"
        bg={checked ? "white" : "studio.fgMuted"}
        transform={checked ? "translateX(14px)" : "none"}
        transition="transform 140ms ease, background 120ms ease"
      />
    </Box>
  );
}

/** A label and a switch in a soft group. */
export function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <Flex align="center" justify="space-between" gap="12px" minH="40px">
      <Text fontSize="13px" color="studio.fg" truncate>
        {label}
      </Text>
      <PanelSwitch label={label} checked={checked} onChange={onChange} />
    </Flex>
  );
}

/** A slider and its value. Continuous drags coalesce into one undo step (`coalesceKey`, ended on release). */
export function ValueSlider({
  label,
  value,
  min,
  max,
  step,
  format = (value) => String(value),
  onChange,
  coalesceKey,
  origin,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (value: number) => string;
  onChange: (value: number, coalesceKey: string) => void;
  coalesceKey: string;
  /** "center": the filled range grows from the middle (a signed value such as Curve). */
  origin?: "start" | "center";
}) {
  const { endCoalesce } = useStudio("endCoalesce");
  return (
    <Flex align="center" gap="10px" h="32px">
      <Slider.Root
        aria-label={[label]}
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={(e) => onChange(e.value[0]!, coalesceKey)}
        onValueChangeEnd={endCoalesce}
        origin={origin}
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
      <Text fontVariantNumeric="tabular-nums" fontSize="12px" color="studio.fgMuted" minW="36px" textAlign="right">
        {format(value)}
      </Text>
    </Flex>
  );
}

/** A dependent control under an effect row: a short caption and the control. */
export function SubRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Flex align="center" gap="10px" minH="36px">
      <Text fontSize="12px" color="studio.fgMuted" w="64px" flexShrink={0}>
        {label}
      </Text>
      <Box flex="1" minW="0">
        {children}
      </Box>
    </Flex>
  );
}

/**
 * One effect: its name, a swatch while on, and its control on the right (a switch, or a value menu for three-state
 * effects); its dependent controls open underneath while it is on.
 */
export function EffectRow({ label, on, control, swatch, children }: { label: string; on: boolean; control: ReactNode; swatch?: ReactNode; children?: ReactNode }) {
  return (
    <Box py="2px">
      <Flex align="center" justify="space-between" gap="12px" minH="40px">
        <Text fontSize="13px" color="studio.fg" truncate>
          {label}
        </Text>
        <Flex align="center" gap="10px">
          {on ? swatch : null}
          {control}
        </Flex>
      </Flex>
      {on && children ? <Box pb="6px">{children}</Box> : null}
    </Box>
  );
}

/** A compact menu showing the current value ("Template", "Off", "Soft"…): for an effect with more than on and off. */
export function ValueMenu<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: readonly { readonly value: T; readonly label: string }[];
  onChange: (value: T) => void;
}) {
  const current = items.find((item) => item.value === value)?.label ?? value;
  return (
    <Menu.Root positioning={{ placement: "bottom-end" }} lazyMount unmountOnExit>
      <Menu.Trigger asChild>
        <Flex
          as="button"
          aria-label={`${label}: ${current}`}
          align="center"
          gap="6px"
          h="30px"
          ps="10px"
          pe="8px"
          borderRadius="8px"
          bg="studio.raised"
          color="studio.fg"
          fontSize="13px"
          fontWeight="500"
          cursor="pointer"
          transition="background 120ms ease"
          _hover={{ bg: "studio.borderStrong" }}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        >
          {current}
          <ChevronDown size={14} aria-hidden />
        </Flex>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          {/* Portaled — mode-invariant studio tokens only */}
          <Menu.Content p="1" minW="148px" bg="studio.raised" borderWidth="0" borderRadius="12px" boxShadow="none" color="studio.fg">
            <Menu.RadioItemGroup value={value} onValueChange={({ value: next }) => onChange(next as T)}>
              {items.map((item) => (
                <Menu.RadioItem key={item.value} value={item.value} {...menuItemProps}>
                  {item.label}
                  <Box ms="auto" w="14px" color="studio.accentFg">
                    <Menu.ItemIndicator>
                      <Check size={14} />
                    </Menu.ItemIndicator>
                  </Box>
                </Menu.RadioItem>
              ))}
            </Menu.RadioItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/** A menu row: 36 px, a soft step up on hover and keyboard highlight. */
export const menuItemProps = {
  gap: "2.5",
  minH: "36px",
  px: "2.5",
  borderRadius: "8px",
  fontSize: "13px",
  color: "studio.fg",
  bg: "transparent",
  cursor: "pointer",
  _hover: { bg: "studio.borderStrong" },
  _highlighted: { bg: "studio.borderStrong" },
} as const;

/** Option chip for choices that wrap (animations); the chosen one takes the accent tint. */
export function Chip({ active, onClick, children, fill = false }: { active: boolean; onClick: () => void; children: ReactNode; fill?: boolean }) {
  return (
    <Flex
      as="button"
      aria-pressed={active}
      align="center"
      justify="center"
      w={fill ? "100%" : undefined}
      minW="0"
      cursor="pointer"
      whiteSpace="nowrap"
      {...chipProps(active)}
      px={fill ? "8px" : "12px"}
      onClick={onClick}
    >
      {children}
    </Flex>
  );
}
