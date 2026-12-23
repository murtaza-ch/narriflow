"use client";

import { useId, useRef, type ReactNode } from "react";
import { Box, Flex, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { AudioLines, SlidersHorizontal, Sparkles } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Slider } from "@narriflow/ui/components/slider";
import { Switch } from "@narriflow/ui/components/switch";
import {
  SPEECH_CLEANUP_MAX_PAUSE_SEC,
  SPEECH_CLEANUP_MIN_PAUSE_SEC,
  type AiSpeechCleanupSettings,
  type RuleSpeechCleanupSettings,
  type SpeechCleanupSettings,
} from "@narriflow/validators";
import {
  BAD_TAKES_HINT,
  FILLER_HINT,
  FILLER_LEVELS,
  PAUSE_LEVELS,
  RULE_FILLER_OPTIONS,
  SPEECH_CLEANUP_MODES,
  rulePauseSeconds,
  rulePausesAt,
  speechCleanupForMode,
  speechCleanupSummary,
  type SpeechCleanupMode,
} from "./speech-cleanup-options";

export interface SpeechCleanupFieldProps {
  value: SpeechCleanupSettings;
  onChange: (value: SpeechCleanupSettings) => void;
  disabled?: boolean;
  /** Set when AI cleanup can't run for these settings; the option is disabled and says why. */
  aiUnavailableReason?: string | null;
  /** A line under the row, such as the AI cleanup estimate. */
  note?: ReactNode;
  /** False inside a drawer or dialog, so the popover stays in its focus scope. */
  portalled?: boolean;
}

/**
 * One "Speech cleanup" row (plan D2): Off, AI cleanup or Rule-based, and a popover with the
 * Studio panel's controls for the chosen mode. Each mode remembers its own settings while the
 * row is mounted, so switching back and forth loses nothing.
 */
export function SpeechCleanupField({ value, onChange, disabled = false, aiUnavailableReason = null, note, portalled = true }: SpeechCleanupFieldProps) {
  const titleId = useId();
  const summaryId = useId();
  const remembered = useRef<Partial<Record<SpeechCleanupMode, SpeechCleanupSettings>>>({});
  remembered.current[value.mode] = value;

  const pick = (mode: SpeechCleanupMode) => {
    if (mode === value.mode) return;
    onChange(remembered.current[mode] ?? speechCleanupForMode(mode));
  };

  return (
    <Stack gap="3" bg="bg.soft" borderRadius="l2" px="3" py="3">
      <Flex align="center" gap="2.5" minW="0">
        <Box color="fg.muted" flexShrink={0}>
          <AudioLines size={16} strokeWidth={1.75} aria-hidden="true" />
        </Box>
        <Box flex="1" minW="0">
          <Text id={titleId} fontSize="14px">
            Speech cleanup
          </Text>
          <Text id={summaryId} fontSize="12px" color="fg.muted" truncate>
            {speechCleanupSummary(value)}
          </Text>
        </Box>
        {value.mode === "off" ? null : (
          <SettingsPopover value={value} onChange={onChange} disabled={disabled} portalled={portalled} />
        )}
      </Flex>
      <SegmentedControl
        aria-labelledby={titleId}
        aria-describedby={summaryId}
        size="sm"
        w="full"
        disabled={disabled}
        value={value.mode}
        onValueChange={(mode) => pick(mode as SpeechCleanupMode)}
        css={{ "& > [data-part=item]": { flex: "1", justifyContent: "center" } }}
        items={SPEECH_CLEANUP_MODES.map((mode) => ({
          value: mode.value,
          disabled: mode.value === "ai" && aiUnavailableReason !== null && value.mode !== "ai",
          label: (
            <Flex as="span" align="center" gap="1.5" title={mode.value === "ai" && aiUnavailableReason ? aiUnavailableReason : mode.title}>
              {mode.value === "ai" ? <Sparkles size={13} aria-hidden="true" /> : null}
              {mode.label}
            </Flex>
          ),
        }))}
      />
      {value.mode === "ai" && aiUnavailableReason ? (
        <Text fontSize="12px" color="warning.fg">
          {aiUnavailableReason}
        </Text>
      ) : null}
      {note ? (
        <Text fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" aria-live="polite">
          {note}
        </Text>
      ) : null}
    </Stack>
  );
}

function SettingsPopover({ value, onChange, disabled, portalled }: { value: AiSpeechCleanupSettings | RuleSpeechCleanupSettings; onChange: (value: SpeechCleanupSettings) => void; disabled: boolean; portalled: boolean }) {
  const content = (
    <Popover.Positioner>
      <Popover.Content w="min(340px, calc(100vw - 32px))" maxH="var(--available-height)" overflowY="auto" p="4">
        <Popover.Arrow />
        <Stack gap="4">
          <Text fontSize="13px" fontWeight="500">
            {value.mode === "ai" ? "AI cleanup" : "Rule-based cleanup"}
          </Text>
          {value.mode === "ai" ? <AiControls value={value} onChange={onChange} /> : <RuleControls value={value} onChange={onChange} />}
        </Stack>
      </Popover.Content>
    </Popover.Positioner>
  );
  return (
    <Popover.Root positioning={{ placement: "bottom-end", strategy: portalled ? "absolute" : "fixed", fitViewport: true }} lazyMount unmountOnExit>
      <Popover.Trigger asChild>
        <Button type="button" variant="ghost" size="xs" flexShrink={0} disabled={disabled} aria-label="Adjust speech cleanup">
          <SlidersHorizontal size={14} aria-hidden="true" />
          Adjust
        </Button>
      </Popover.Trigger>
      {portalled ? <Portal>{content}</Portal> : content}
    </Popover.Root>
  );
}

function Control({ label, labelId, aside, hint, children }: { label: string; labelId: string; aside?: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <Stack gap="2">
      <Flex align="center" justify="space-between" gap="3" minH="20px">
        <Text id={labelId} fontSize="13px" color="fg">
          {label}
        </Text>
        {aside}
      </Flex>
      {children}
      {hint ? (
        <Text fontSize="12px" color="fg.muted" lineHeight="1.5">
          {hint}
        </Text>
      ) : null}
    </Stack>
  );
}

const fullWidth = { "& > [data-part=item]": { flex: "1", justifyContent: "center" } };

function AiControls({ value, onChange }: { value: AiSpeechCleanupSettings; onChange: (value: SpeechCleanupSettings) => void }) {
  const pausesId = useId();
  const fillersId = useId();
  const badTakesId = useId();
  return (
    <>
      <Control label="Pauses" labelId={pausesId} hint={PAUSE_LEVELS.find((level) => level.value === value.pauses)?.title}>
        <SegmentedControl
          aria-labelledby={pausesId}
          size="sm"
          w="full"
          css={fullWidth}
          value={value.pauses}
          onValueChange={(pauses) => onChange({ ...value, pauses: pauses as AiSpeechCleanupSettings["pauses"] })}
          items={PAUSE_LEVELS.map((level) => ({ value: level.value, label: level.label }))}
        />
      </Control>
      <Control label="Filler words" labelId={fillersId} hint={FILLER_HINT[value.fillers]}>
        <SegmentedControl
          aria-labelledby={fillersId}
          size="sm"
          w="full"
          css={fullWidth}
          value={value.fillers}
          onValueChange={(fillers) => onChange({ ...value, fillers: fillers as AiSpeechCleanupSettings["fillers"] })}
          items={FILLER_LEVELS.map((level) => ({ value: level.value, label: level.label }))}
        />
      </Control>
      <Control
        label="Bad takes"
        labelId={badTakesId}
        hint={BAD_TAKES_HINT}
        aside={<Switch checked={value.badTakes} onCheckedChange={(badTakes) => onChange({ ...value, badTakes })} inputProps={{ "aria-labelledby": badTakesId }} />}
      />
      <Text fontSize="12px" color="fg.subtle" lineHeight="1.5" borderTopWidth="1px" borderColor="border" pt="3">
        1 credit per started clip minute, for delivered clips only. If the AI can't answer, the clip gets Rule-based cleanup and nothing is charged.
      </Text>
    </>
  );
}

function RuleControls({ value, onChange }: { value: RuleSpeechCleanupSettings; onChange: (value: SpeechCleanupSettings) => void }) {
  const pausesId = useId();
  const fillersId = useId();
  const pausesOn = value.pauses !== "off";
  const seconds = rulePauseSeconds(value.pauses);
  return (
    <>
      <Control
        label="Pauses"
        labelId={pausesId}
        aside={<Switch checked={pausesOn} onCheckedChange={(on) => onChange({ ...value, pauses: on ? rulePausesAt(seconds) : "off" })} inputProps={{ "aria-labelledby": pausesId }} />}
      >
        <Stack gap="2" opacity={pausesOn ? 1 : 0.5} transition="opacity 120ms ease">
          <Flex justify="space-between" align="baseline" gap="3">
            <Text fontSize="12px" color="fg.muted">
              Remove pauses longer than
            </Text>
            <Text fontSize="13px" fontWeight="500" fontVariantNumeric="tabular-nums">
              {seconds.toFixed(1)} s
            </Text>
          </Flex>
          <Slider
            value={seconds}
            min={SPEECH_CLEANUP_MIN_PAUSE_SEC}
            max={SPEECH_CLEANUP_MAX_PAUSE_SEC}
            step={0.1}
            disabled={!pausesOn}
            onValueChange={(next) => onChange({ ...value, pauses: rulePausesAt(next as number) })}
            aria-label={["Shortest pause to remove"]}
            getAriaValueText={({ value: valueSec }) => `${valueSec.toFixed(1)} seconds`}
          />
        </Stack>
      </Control>
      <Control label="Filler words" labelId={fillersId}>
        <Stack gap="2" role="group" aria-labelledby={fillersId}>
          {RULE_FILLER_OPTIONS.map((option) => (
            <Checkbox
              key={option.value}
              size="sm"
              checked={value.fillers.includes(option.value)}
              onCheckedChange={(on) =>
                onChange({
                  ...value,
                  // Kept in the catalog's order, so two ways of ticking the same boxes save the same setting.
                  fillers: RULE_FILLER_OPTIONS.map((entry) => entry.value).filter((category) => (category === option.value ? on : value.fillers.includes(category))),
                })
              }
            >
              <Text as="span" fontSize="13px">
                {option.label}{" "}
                <Text as="span" color="fg.muted" fontSize="12px">
                  {option.hint}
                </Text>
              </Text>
            </Checkbox>
          ))}
        </Stack>
      </Control>
    </>
  );
}
