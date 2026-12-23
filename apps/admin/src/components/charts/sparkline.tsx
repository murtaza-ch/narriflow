import { Box, chakra } from "@chakra-ui/react";
import { useId } from "react";
import { chartVars, type ChartTone, toneColor } from "./colors";

const HEIGHT = 28;
const PAD = 2;

/**
 * The shape of a series under its figure, with no axes. Flows stand on zero; a
 * `level` such as a balance is fitted to its own range, or its movement would
 * not show at this size.
 */
export function Sparkline({ values, level = false, tone = "primary" }: { values: readonly number[]; level?: boolean; tone?: ChartTone }) {
  const gradient = useId().replaceAll(":", "");
  const low = Math.min(...values);
  const high = Math.max(...values);
  const top = level ? high : Math.max(0, high);
  // A third of the height stays filled under the lowest point of a level.
  const bottom = level && low > 0 ? low - (high - low) / 2 : Math.min(0, low);
  const span = top - bottom;
  // Nothing happened: a quiet line along the bottom rather than an empty space.
  const flat = span === 0 || values.length < 2;
  const y = (value: number) => (flat ? HEIGHT - PAD : PAD + ((top - value) / span) * (HEIGHT - PAD * 2));
  // The area closes on zero, or on the bottom of a fitted level.
  const floor = y(Math.max(0, bottom));
  const line = flat
    ? `M0,${floor} L100,${floor}`
    : values.map((value, index) => `${index ? "L" : "M"}${((index / (values.length - 1)) * 100).toFixed(2)},${y(value).toFixed(2)}`).join(" ");
  const color = flat ? "var(--chakra-colors-border-emphasized)" : toneColor(tone);

  return (
    <Box css={chartVars} h={`${HEIGHT}px`} aria-hidden>
      <chakra.svg viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" w="full" h="full" display="block" overflow="visible">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.14} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {flat ? null : <path d={`${line} L100,${floor} L0,${floor} Z`} fill={`url(#${gradient})`} />}
        <path d={line} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </chakra.svg>
    </Box>
  );
}
