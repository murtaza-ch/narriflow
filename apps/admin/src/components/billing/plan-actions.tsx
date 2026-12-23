import { Field, Flex, Stack, Text } from "@chakra-ui/react";
import {
  changeAdminFreePlanEnd,
  confirmAdminPlanChange,
  endAdminFreePlan,
  quoteAdminPlanChange,
  startAdminFreePlan,
} from "@narriflow/api-client/admin/subscriptions";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { toaster } from "@narriflow/ui/components/toaster";
import type { BillingInterval, PaidPricingTier } from "@narriflow/validators";
import type { AdminPlanQuote } from "@narriflow/validators/admin/subscriptions";
import { useState } from "react";
import { describeActionFailure } from "../../lib/action-form";
import { formatMoney, formatUtc } from "../../lib/format";
import { useWrite } from "../../lib/use-write";
import { ActionDialog } from "../action-dialog";
import { tierName } from "../workspace-status";
import type { RecipientProps } from "../recipient";
import { type Opening, recipientOf, reportSync } from "./dialog-props";
import { type BillingTarget, freePlanDateBounds, isDateWithin } from "./form";

const TIERS: PaidPricingTier[] = ["creator", "pro", "business"];
const INTERVALS: BillingInterval[] = ["monthly", "annual"];
const intervalName = (interval: BillingInterval) => (interval === "monthly" ? "Monthly" : "Annual");

function TierPicker({ value, onChange }: { value: PaidPricingTier; onChange(tier: PaidPricingTier): void }) {
  return (
    <Field.Root>
      <Field.Label>Plan</Field.Label>
      <SegmentedControl
        aria-label="Plan"
        value={value}
        items={TIERS.map((tier) => ({ value: tier, label: tierName(tier) }))}
        onValueChange={(tier) => onChange(tier as PaidPricingTier)}
      />
    </Field.Root>
  );
}

/** Priced first, then confirmed: the quote is what the confirmation applies. */
export function ChangePlan({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  const [tier, setTier] = useState<PaidPricingTier>("pro");
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [quote, setQuote] = useState<AdminPlanQuote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const current = quote && quote.tier === tier && quote.interval === interval ? quote : null;

  function choose(next: () => void) {
    next();
    setQuote(null);
    setProblem(null);
  }

  async function price() {
    setQuoting(true);
    setProblem(null);
    try {
      // A quote charges nothing, so each one is its own request.
      setQuote(await quoteAdminPlanChange(write(crypto.randomUUID()), target.workspaceId, { tier, interval }));
    } catch (error) {
      setProblem(describeActionFailure(error).message);
    } finally {
      setQuoting(false);
    }
  }

  return (
    <ActionDialog
      {...opening}
      permission="subscription.manage"
      title="Change plan"
      recipient={recipientOf(target)}
      confirmLabel="Change plan"
      successMessage="Plan change sent"
      ready={current !== null}
      consequences={
        current
          ? current.kind === "immediate"
            ? [`The saved card is charged ${formatMoney(current.amountDue, current.currency, { exact: true })} now.`]
            : [`Takes effect ${formatUtc(new Date(current.effectiveAt))}. Nothing is charged now.`]
          : undefined
      }
      onOpen={() => {
        setQuote(null);
        setProblem(null);
      }}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!current) return;
        const result = await confirmAdminPlanChange(write(idempotencyKey), target.workspaceId, {
          quoteId: current.id,
          reason,
        });
        if (result.kind === "pending_payment") {
          toaster.create({
            type: "warning",
            title: "Waiting for payment",
            description: "The owner finishes it on their Billing page. The plan changes once paid.",
          });
        } else reportSync(result);
      }}
    >
      <Stack gap="3">
        <TierPicker value={tier} onChange={(value) => choose(() => setTier(value))} />
        <Field.Root>
          <Field.Label>Billing</Field.Label>
          <SegmentedControl
            aria-label="Billing interval"
            value={interval}
            items={INTERVALS.map((value) => ({ value, label: intervalName(value) }))}
            onValueChange={(value) => choose(() => setInterval(value as BillingInterval))}
          />
        </Field.Root>
        <Flex align="center" gap="3" wrap="wrap">
          <Button type="button" size="sm" variant="outline" loading={quoting} onClick={() => void price()}>
            Get quote
          </Button>
          {current ? (
            <Text fontSize="13px" fontVariantNumeric="tabular-nums">
              {tierName(current.tier)} {intervalName(current.interval).toLowerCase()}:{" "}
              {formatMoney(current.amountDue, current.currency, { exact: true })} due now
            </Text>
          ) : null}
        </Flex>
        {problem ? (
          <Text role="alert" fontSize="13px" color="danger.fg">
            {problem}
          </Text>
        ) : null}
      </Stack>
    </ActionDialog>
  );
}

function EndDateField({ value, onChange }: { value: string; onChange(value: string): void }) {
  const bounds = freePlanDateBounds();
  return (
    <Field.Root required invalid={value !== "" && !isDateWithin(value, bounds)}>
      <Field.Label>Last day (UTC)</Field.Label>
      <Input type="date" min={bounds.min} max={bounds.max} value={value} onChange={(event) => onChange(event.target.value)} />
      <Field.ErrorText>Choose a day from tomorrow to two years ahead.</Field.ErrorText>
    </Field.Root>
  );
}

export function StartFreePlan({
  workspaceId,
  recipient,
  ...opening
}: Opening & { workspaceId: string; recipient: RecipientProps }) {
  const write = useWrite();
  const [tier, setTier] = useState<PaidPricingTier>("pro");
  const [endsOn, setEndsOn] = useState("");
  return (
    <ActionDialog
      {...opening}
      permission="plan.comp"
      title="Start a free plan"
      recipient={recipient}
      confirmLabel="Start free plan"
      successMessage="Free plan started"
      ready={isDateWithin(endsOn, freePlanDateBounds())}
      consequences={[
        "No card is needed and nothing is charged.",
        "It ends at the end of that day and does not renew.",
        "Team seats are free while it lasts.",
      ]}
      onOpen={() => {
        setTier("pro");
        setEndsOn("");
      }}
      onSubmit={async ({ reason, idempotencyKey }) =>
        reportSync(await startAdminFreePlan(write(idempotencyKey), workspaceId, { tier, endsOn, reason }))
      }
    >
      <Stack gap="3">
        <TierPicker value={tier} onChange={setTier} />
        <EndDateField value={endsOn} onChange={setEndsOn} />
      </Stack>
    </ActionDialog>
  );
}

export function ChangeFreePlanEnd({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  const [endsOn, setEndsOn] = useState("");
  return (
    <ActionDialog
      {...opening}
      permission="plan.comp"
      title="Change end date"
      recipient={recipientOf(target)}
      description={target.endsAt ? `The free plan ends ${formatUtc(new Date(target.endsAt))}.` : undefined}
      confirmLabel="Change date"
      successMessage="End date changed"
      ready={isDateWithin(endsOn, freePlanDateBounds())}
      onOpen={() => setEndsOn("")}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId) return;
        reportSync(
          await changeAdminFreePlanEnd(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            endsOn,
            reason,
          }),
        );
      }}
    >
      <EndDateField value={endsOn} onChange={setEndsOn} />
    </ActionDialog>
  );
}

export function EndFreePlan({ target, ...opening }: Opening & { target: BillingTarget }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="plan.comp"
      title="End free plan"
      recipient={recipientOf(target)}
      confirmLabel="End it now"
      successMessage="Free plan ended"
      destructive
      consequences={[
        "The workspace moves to Free now, and team members lose access.",
        "The 28-day project retention of a downgrade starts.",
      ]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (!target.subscriptionId) return;
        reportSync(
          await endAdminFreePlan(write(idempotencyKey), target.workspaceId, {
            subscriptionId: target.subscriptionId,
            reason,
          }),
        );
      }}
    />
  );
}
