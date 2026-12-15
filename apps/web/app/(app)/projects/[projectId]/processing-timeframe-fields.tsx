"use client";

import { Box, Grid, Text } from "@chakra-ui/react";
import { NumberInput } from "@narriflow/ui/components/number-input";
import { ProcessingTimeline } from "../../_shared/processing-timeline";
import type { ProcessingRange } from "../../upload/_lib/recipe-settings";

interface ProcessingTimeframeFieldsProps {
  /** Whole seconds, or null while the source's length isn't known. */
  sourceDurationSec: number | null;
  /** Frames from across the source, drawn behind the range. */
  frames?: string[];
  /** Whole seconds; null means the source's own start or end. */
  value: ProcessingRange;
  onChange: (value: ProcessingRange) => void;
}

/** The handles' range as it is submitted: whole seconds at least one apart, and null where a handle rests on the source's edge. */
export function timeframeFromHandles(startSec: number, endSec: number, durationSec: number): ProcessingRange {
  const start = Math.max(0, Math.floor(startSec));
  const end = Math.max(start + 1, Math.floor(endSec));
  return { processingStartSec: start > 0 ? start : null, processingEndSec: end < durationSec ? end : null };
}

/** A typed second, or null while the field is empty. */
function typedSecond(value: number): number | null {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null;
}

export function ProcessingTimeframeFields({ sourceDurationSec, frames = [], value, onChange }: ProcessingTimeframeFieldsProps) {
  if (!sourceDurationSec || sourceDurationSec <= 0) {
    return (
      <Box>
        <Text textStyle="eyebrow" color="fg.muted" mb="1.5">
          Processing timeframe
        </Text>
        <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap="2">
          <NumberInput
            size="sm"
            min={0}
            step={1}
            value={value.processingStartSec === null ? "" : String(value.processingStartSec)}
            onValueChange={(_, seconds) => onChange({ ...value, processingStartSec: typedSecond(seconds) })}
            placeholder="Start seconds"
            inputProps={{ "aria-label": "Start seconds" }}
          />
          <NumberInput
            size="sm"
            min={0}
            step={1}
            value={value.processingEndSec === null ? "" : String(value.processingEndSec)}
            onValueChange={(_, seconds) => onChange({ ...value, processingEndSec: typedSecond(seconds) })}
            placeholder="End seconds"
            inputProps={{ "aria-label": "End seconds" }}
          />
        </Grid>
      </Box>
    );
  }

  return (
    <ProcessingTimeline
      frames={frames}
      durationSec={sourceDurationSec}
      startSec={value.processingStartSec ?? 0}
      endSec={value.processingEndSec ?? sourceDurationSec}
      disabled={false}
      hasSource
      onChange={(start, end) => onChange(timeframeFromHandles(start, end, sourceDurationSec))}
    />
  );
}
