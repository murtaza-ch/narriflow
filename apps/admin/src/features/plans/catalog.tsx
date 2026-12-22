import { Flex, Grid, Stack, Table, Text } from "@chakra-ui/react";
import { adminPlanFactsOptions } from "@narriflow/api-client/admin/plans";
import {
  BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS,
  PLAN_CATALOG,
  planComparison,
  PRICING_TIER_ORDER,
  type PricingTier,
} from "@narriflow/validators";
import type { AdminPlanFacts } from "@narriflow/validators/admin/plans";
import { useQuery } from "@tanstack/react-query";
import { Check, Minus } from "lucide-react";
import { ErrorState } from "../../components/error-state";
import { Money } from "../../components/money";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

/** The catalog as the code defines it, with what the database and environment add. Read only. */
export function PlanCatalog() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminPlanFactsOptions(transport, scope));
  return (
    <Stack gap="4">
      {result.error && !result.data ? <ErrorState error={result.error} onRetry={() => void result.refetch()} /> : null}
      <Grid templateColumns={{ base: "1fr", md: "repeat(2, minmax(0, 1fr))", "2xl": "repeat(4, minmax(0, 1fr))" }} gap="3">
        {PRICING_TIER_ORDER.map((tier) => (
          <PlanCard key={tier} tier={tier} facts={result.data} />
        ))}
      </Grid>
      <Comparison />
    </Stack>
  );
}

function PlanCard({ tier, facts }: { tier: PricingTier; facts: AdminPlanFacts | undefined }) {
  const plan = PLAN_CATALOG[tier];
  const counts = facts?.tiers.find((row) => row.tier === tier);
  const prices = facts?.prices.filter((price) => price.tier === tier) ?? [];
  const loading = "…";
  return (
    <Panel title={plan.name}>
      <PropertyList>
        <Property label="Monthly">
          <Money amountMinor={plan.monthlyPriceCents} />
        </Property>
        <Property label="Annual">
          <Money amountMinor={plan.annualPriceCents} />
        </Property>
        {tier === "business" ? (
          <Property label="Extra seat">
            <Money amountMinor={BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS.monthly} /> a month,{" "}
            <Money amountMinor={BUSINESS_ADDITIONAL_SEAT_PRICE_CENTS.annual} /> a year
          </Property>
        ) : null}
        {tier === "free" ? null : (
          <>
            <Property label="Paying">{counts ? formatNumber(counts.subscribers) : loading}</Property>
            <Property label="On trial">{counts ? formatNumber(counts.trialing) : loading}</Property>
            <Property label="Est. list MRR">
              {counts ? <Money amountMinor={Math.round(counts.estimatedMrrUsd * 100)} /> : loading}
            </Property>
            <Property label="Stripe prices">
              {facts ? (
                <Flex gap="1" wrap="wrap">
                  {prices.map((price) => (
                    <ToneBadge key={`${price.interval}-${price.seat}`} tone={price.configured ? "success" : "warning"}>
                      {`${price.seat ? "Seat " : ""}${price.interval}: ${price.configured ? "Configured" : "Missing"}`}
                    </ToneBadge>
                  ))}
                </Flex>
              ) : (
                loading
              )}
            </Property>
          </>
        )}
      </PropertyList>
    </Panel>
  );
}

function Comparison() {
  return (
    <Panel title="Limits and features" description="From the plan catalog. Changing it is a code change.">
      <Table.ScrollArea tabIndex={0} role="region" aria-label="Limits and features by plan">
        <Table.Root size="sm" fontSize="13px">
          <Table.Header>
            <Table.Row>
              <Table.ColumnHeader>Feature</Table.ColumnHeader>
              {PRICING_TIER_ORDER.map((tier) => (
                <Table.ColumnHeader key={tier}>{PLAN_CATALOG[tier].name}</Table.ColumnHeader>
              ))}
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {planComparison().flatMap((group) => [
              <Table.Row key={group.title}>
                <Table.Cell colSpan={PRICING_TIER_ORDER.length + 1} fontWeight="500" bg="bg.subtle">
                  {group.title}
                </Table.Cell>
              </Table.Row>,
              ...group.rows.map((row) => (
                <Table.Row key={`${group.title}-${row.label}`}>
                  <Table.Cell>{row.label}</Table.Cell>
                  {PRICING_TIER_ORDER.map((tier) => (
                    <Table.Cell key={tier} fontVariantNumeric="tabular-nums">
                      <Value value={row.values[tier]} />
                    </Table.Cell>
                  ))}
                </Table.Row>
              )),
            ])}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
    </Panel>
  );
}

function Value({ value }: { value: string | boolean }) {
  if (typeof value === "string") return <Text as="span">{value}</Text>;
  const Icon = value ? Check : Minus;
  return <Icon size={14} aria-label={value ? "Included" : "Not included"} role="img" />;
}
