/**
 * Several key figures in one surface, split by hairlines. With `onSelect` the
 * cells are tabs that choose what the chart below shows.
 */
import { Box, chakra, Flex, Portal, SimpleGrid, Text, Tooltip } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Info } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef } from "react";
import type { Change } from "../lib/format";
import { Sparkline } from "./charts/sparkline";

export interface Metric {
  id: string;
  label: string;
  value: ReactNode;
  /** Against the previous period. `good` says which direction is welcome. */
  change?: Change & { good?: "up" | "down" };
  /** One short line under the value, when a change alone does not say it. */
  context?: ReactNode;
  /** The shape of the figure over the range, oldest first. */
  spark?: readonly number[];
  /** The figure is a level, such as a balance: its sparkline fits its own range. */
  level?: boolean;
  /** Why the figure is incomplete. Not for cells that are tabs. */
  partial?: string;
}

const ARROWS = { up: ArrowUpRight, down: ArrowDownRight, flat: ArrowRight };

/** The last cell of a short last row stretches, so no hole shows the hairline colour. */
function stretch(index: number, count: number, columns: number): string {
  const over = count % columns;
  return index === count - 1 && over ? `span ${columns - over + 1}` : "span 1";
}

export function MetricStrip({
  metrics,
  label,
  loading = false,
  framed = true,
  selected,
  onSelect,
  controls,
}: {
  metrics: readonly Metric[];
  label: string;
  loading?: boolean;
  /** False inside a panel, where the strip is a band between hairlines. */
  framed?: boolean;
  selected?: string;
  onSelect?: (id: string) => void;
  /** The element the selected cell draws. */
  controls?: string;
}) {
  const list = useRef<HTMLDivElement>(null);
  const count = metrics.length;
  const middle = count > 4 ? 3 : count;

  function move(event: KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const to = event.key === "Home" ? 0 : event.key === "End" ? count - 1 : step ? (index + step + count) % count : null;
    const next = to === null ? undefined : metrics[to];
    if (!next || !onSelect) return;
    event.preventDefault();
    onSelect(next.id);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to as number]?.focus();
  }

  return (
    <SimpleGrid
      ref={list}
      role={onSelect ? "tablist" : "group"}
      aria-label={label}
      columns={{ base: Math.min(2, count), md: middle, lg: count }}
      gap="1px"
      bg="border.subtle"
      overflow="hidden"
      borderColor={framed ? "border.card" : "border.subtle"}
      borderWidth={framed ? "1px" : "0"}
      borderBlockWidth="1px"
      borderRadius={framed ? "12px" : "0"}
    >
      {metrics.map((metric, index) => {
        const span = { base: stretch(index, count, 2), md: stretch(index, count, middle), lg: "span 1" };
        const body = <Body metric={metric} loading={loading} />;
        if (!onSelect) {
          return (
            <Box key={metric.id} bg="bg.panel" p="4" minW="0" gridColumn={span}>
              {body}
            </Box>
          );
        }
        const active = metric.id === selected;
        return (
          <chakra.button
            key={metric.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={controls}
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect(metric.id)}
            onKeyDown={(event: KeyboardEvent) => move(event, index)}
            position="relative"
            display="block"
            textAlign="start"
            bg="bg.panel"
            p="4"
            minW="0"
            gridColumn={span}
            cursor="pointer"
            _hover={{ bg: active ? "bg.panel" : "bg.soft" }}
            _focusVisible={{ outlineOffset: "-2px", borderRadius: "4px" }}
            css={active ? { boxShadow: "inset 0 -2px 0 {colors.accent.solid}" } : undefined}
          >
            {body}
          </chakra.button>
        );
      })}
    </SimpleGrid>
  );
}

function Body({ metric, loading }: { metric: Metric; loading: boolean }) {
  return (
    <Flex direction="column" gap="1" minW="0" h="full">
      <Flex align="center" justify="space-between" gap="2" minH="4">
        <Text fontSize="12px" lineHeight="16px" color="fg.muted" truncate>
          {metric.label}
        </Text>
        {metric.partial && !loading ? <Partial why={metric.partial} /> : null}
      </Flex>
      {loading ? (
        <>
          <Bone h="6" w="20" my="1" />
          <Bone h="3" w="14" my="0.5" />
        </>
      ) : (
        <>
          <Text fontSize="26px" lineHeight="32px" fontWeight="600" letterSpacing="-0.02em" fontVariantNumeric="tabular-nums" truncate>
            {metric.value}
          </Text>
          <Flex align="center" columnGap="2" minH="4" fontSize="12px" lineHeight="16px" wrap="wrap">
            {metric.change ? <Delta change={metric.change} /> : null}
            {metric.context ? (
              <Text as="span" color="fg.muted">
                {metric.context}
              </Text>
            ) : null}
          </Flex>
        </>
      )}
      {metric.spark ? <Box mt="2">{loading ? <Bone h="28px" w="full" /> : <Sparkline values={metric.spark} level={metric.level} />}</Box> : null}
    </Flex>
  );
}

export function Delta({ change }: { change: Change & { good?: "up" | "down" } }) {
  const Arrow = ARROWS[change.direction];
  const flat = change.direction === "flat";
  const bad = !flat && change.direction !== (change.good ?? "up");
  return (
    <Flex as="span" align="center" gap="0.5" fontWeight="500" color={bad ? "danger.fg" : flat ? "fg.muted" : "fg"} whiteSpace="nowrap">
      {flat ? null : <Arrow size={13} aria-hidden />}
      {change.label}
    </Flex>
  );
}

/** Beside a figure that cannot see its whole period. */
export function Partial({ why }: { why: string }) {
  return (
    <Tooltip.Root openDelay={100} closeDelay={100}>
      <Tooltip.Trigger asChild>
        <Flex as="span" align="center" gap="1" fontSize="12px" lineHeight="16px" color="fg.muted" flexShrink={0} cursor="help" tabIndex={0} aria-label={`Partial: ${why}`}>
          Partial
          <Info size={12} aria-hidden />
        </Flex>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content maxW="64">{why}</Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}
