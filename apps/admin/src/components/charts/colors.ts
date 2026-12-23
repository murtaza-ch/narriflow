/**
 * The series colours, in their fixed order: blue, the brand's slate, then a pale
 * step of the blue. Blue and slate hold 3:1 and colour vision separation on the
 * panel in both modes; the pale blue does not, so it needs its legend and table.
 * Red and amber are only for failures and warnings, so no series takes them.
 *
 * Every chart root sets `chartVars`, and marks and swatches read the variables,
 * so both colour modes switch without a render.
 */
export type ChartTone = "primary" | "secondary" | "tertiary" | "danger" | "warning";

export const chartVars = {
  "--chart-primary": { base: "{colors.blue.600}", _dark: "{colors.blue.500}" },
  "--chart-secondary": "{colors.brand.500}",
  "--chart-tertiary": "{colors.blue.300}",
  "--chart-danger": "{colors.danger.solid}",
  "--chart-warning": "{colors.warning.solid}",
} as const;

export const toneColor = (tone: ChartTone) => `var(--chart-${tone})`;
