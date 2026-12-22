import { Card, Flex, Text } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { describeChange, describePointChange } from "../lib/format";

const ARROWS = { up: ArrowUpRight, down: ArrowDownRight, flat: ArrowRight };

export interface StatChange {
  current: number;
  previous: number;
  /** Which way is good news. Failures and costs are "down". */
  good?: "up" | "down";
  /** For rates between 0 and 1: show the difference in percentage points. */
  unit?: "points";
}

export function StatCard({
  label,
  value,
  change,
  hint = "vs previous period",
  note,
  loading = false,
}: {
  label: string;
  value: ReactNode;
  change?: StatChange;
  hint?: string;
  /** One line under the value, such as why there is no change to show. */
  note?: ReactNode;
  loading?: boolean;
}) {
  return (
    <Card.Root minW="0">
      <Card.Body p="4" gap="1.5">
        <Text fontSize="13px" color="fg.muted">
          {label}
        </Text>
        {loading ? (
          <Bone h="8" w="24" />
        ) : (
          <Text fontSize="24px" fontWeight="500" lineHeight="32px" fontVariantNumeric="tabular-nums" truncate>
            {value}
          </Text>
        )}
        {change && !loading ? <ChangeLine change={change} hint={hint} /> : null}
        {note && !loading ? (
          <Text fontSize="12px" color="fg.muted">
            {note}
          </Text>
        ) : null}
      </Card.Body>
    </Card.Root>
  );
}

function ChangeLine({ change, hint }: { change: StatChange; hint: string }) {
  const describe = change.unit === "points" ? describePointChange : describeChange;
  const { direction, label } = describe(change.current, change.previous);
  const Arrow = ARROWS[direction];
  const bad = direction !== "flat" && direction !== (change.good ?? "up");
  return (
    <Flex align="center" gap="1" fontSize="12px" wrap="wrap">
      <Flex align="center" gap="1" color={bad ? "danger.fg" : direction === "flat" ? "fg.muted" : "accent.fg"} fontWeight="500">
        <Arrow size={13} aria-hidden />
        {label}
      </Flex>
      <Text color="fg.muted">{hint}</Text>
    </Flex>
  );
}
