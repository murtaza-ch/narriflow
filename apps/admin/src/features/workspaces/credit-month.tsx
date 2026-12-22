import { Flex, Stack, Text } from "@chakra-ui/react";
import type { AdminWorkspaceCredits } from "@narriflow/validators/admin/credits";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { formatNumber } from "../../lib/format";
import { CreditMeter, DailyUsage } from "./credit-usage";

const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
export const formatMonth = (value: string) => month.format(new Date(value));

/** This month as a sum, where it went, and when it went. */
export function CreditMonth({ workspaceId, month: facts }: { workspaceId: string; month: AdminWorkspaceCredits["month"] }) {
  const raised = facts.allowance - facts.planCredits;
  return (
    <Panel
      title="Credits this month"
      description={
        <>
          {formatMonth(facts.periodStart)}, UTC · renews <RelativeTime value={facts.renewsAt} />
        </>
      }
    >
      <Stack gap="4">
        <Flex columnGap={{ base: "3", md: "5" }} rowGap="2" wrap="wrap" align="flex-end">
          <Term label="Plan" value={facts.planCredits} />
          {raised > 0 ? (
            <>
              <Operator>+</Operator>
              <Term label="Override" value={raised} />
            </>
          ) : null}
          <Operator>+</Operator>
          <Term label="Granted" value={facts.granted} />
          <Operator>=</Operator>
          <Term label="Limit" value={facts.limit} />
        </Flex>
        <CreditMeter used={facts.used} held={facts.reserved} limit={facts.limit} />
        <DailyUsage workspaceId={workspaceId} />
      </Stack>
    </Panel>
  );
}

function Term({ label, value }: { label: string; value: number }) {
  return (
    <Flex direction="column">
      <Text fontSize="12px" lineHeight="16px" color="fg.muted">
        {label}
      </Text>
      <Text fontSize="26px" lineHeight="32px" fontWeight="600" letterSpacing="-0.02em" fontVariantNumeric="tabular-nums">
        {formatNumber(value)}
      </Text>
    </Flex>
  );
}

function Operator({ children }: { children: string }) {
  return (
    <Text fontSize="20px" lineHeight="32px" color="fg.subtle">
      {children}
    </Text>
  );
}
