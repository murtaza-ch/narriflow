import { Field, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import {
  createAdminCoupon,
  createAdminPromotionCode,
  deactivateAdminPromotionCode,
  deleteAdminCoupon,
} from "@narriflow/api-client/admin/coupons";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import type { AdminCoupon, AdminPromotionCode } from "@narriflow/validators/admin/coupons";
import { type ReactNode, useId, useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { CouponPicker } from "../../components/billing/coupon-picker";
import type { Opening } from "../../components/billing/dialog-props";
import { useWrite } from "../../lib/use-write";
import {
  type CouponDraft,
  couponBody,
  EMPTY_COUPON,
  emptyPromotionCode,
  type PromotionCodeDraft,
  promotionCodeBody,
} from "./form";

const PERMISSION = "coupons.manage";
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const CODE_HELP = "Letters, numbers and dashes. Customers type it at checkout.";

/** A titled set of fields, separated from the next by a hairline. */
function FieldGroup({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Stack role="group" aria-labelledby={id} gap="3" pb="4" borderBottomWidth="1px" borderColor="border.subtle">
      <Text id={id} fontSize="13px" lineHeight="20px" fontWeight="600">
        {title}
      </Text>
      {children}
    </Stack>
  );
}

const TWO_COLUMNS = { base: "1fr", sm: "1fr 1fr" };

export function NewCoupon(opening: Opening) {
  const write = useWrite();
  const [draft, setDraft] = useState<CouponDraft>(EMPTY_COUPON);
  const change = (patch: Partial<CouponDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const body = couponBody(draft);

  return (
    <ActionDialog
      {...opening}
      permission={PERMISSION}
      title="New coupon"
      size="md"
      description="A coupon cannot be changed once it is created, only deleted."
      confirmLabel="Create coupon"
      successMessage="Coupon created"
      ready={body !== null}
      onOpen={() => setDraft(EMPTY_COUPON)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (body) await createAdminCoupon(write(idempotencyKey), { ...body, reason });
      }}
    >
      <FieldGroup title="Discount">
        <Field.Root required>
          <Field.Label>
            Name
            <Field.RequiredIndicator />
          </Field.Label>
          <Input value={draft.name} maxLength={40} onChange={(event) => change({ name: event.target.value })} />
          <Field.HelperText>Shown on invoices.</Field.HelperText>
        </Field.Root>
        <Flex gap="3" align="flex-end" wrap="wrap">
          <Stack gap="1.5">
            <Text textStyle="sm" fontWeight="medium" aria-hidden>
              Type
            </Text>
            <SegmentedControl
              aria-label="Discount type"
              value={draft.kind}
              items={[
                { value: "percent", label: "Percent off" },
                { value: "amount", label: "Amount off" },
              ]}
              onValueChange={(kind) => change({ kind: kind as CouponDraft["kind"], value: "" })}
            />
          </Stack>
          <Field.Root required flex="1 1 160px">
            <Field.Label>
              {draft.kind === "percent" ? "Percent" : "Amount in US dollars"}
              <Field.RequiredIndicator />
            </Field.Label>
            <Input inputMode="decimal" value={draft.value} onChange={(event) => change({ value: event.target.value })} />
          </Field.Root>
        </Flex>
      </FieldGroup>
      <FieldGroup title="Validity">
        {/* Three in a row, or two by two once "Months" joins them. */}
        <Grid templateColumns={draft.duration === "repeating" ? TWO_COLUMNS : { base: "1fr", sm: "repeat(3, 1fr)" }} gap="3">
          <Field.Root>
            <Field.Label>Applies for</Field.Label>
            <Select
              ariaLabel="Applies for"
              value={draft.duration}
              items={[
                { value: "once", label: "Once" },
                { value: "repeating", label: "Several months" },
                { value: "forever", label: "Forever" },
              ]}
              onValueChange={(duration) => change({ duration: duration as CouponDraft["duration"] })}
            />
          </Field.Root>
          {draft.duration === "repeating" ? (
            <Field.Root required>
              <Field.Label>
                Months
                <Field.RequiredIndicator />
              </Field.Label>
              <Input inputMode="numeric" value={draft.months} onChange={(event) => change({ months: event.target.value })} />
            </Field.Root>
          ) : null}
          <Field.Root>
            <Field.Label>Redemption limit</Field.Label>
            <Input
              inputMode="numeric"
              placeholder="No limit"
              value={draft.maxRedemptions}
              onChange={(event) => change({ maxRedemptions: event.target.value })}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Redeem by</Field.Label>
            <Input type="date" min={tomorrow()} value={draft.redeemBy} onChange={(event) => change({ redeemBy: event.target.value })} />
          </Field.Root>
        </Grid>
      </FieldGroup>
      <FieldGroup title="Checkout code">
        <Field.Root>
          <Field.Label>Promotion code (optional)</Field.Label>
          <Input
            value={draft.code}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => change({ code: event.target.value.toUpperCase() })}
          />
          <Field.HelperText>{CODE_HELP}</Field.HelperText>
        </Field.Root>
      </FieldGroup>
    </ActionDialog>
  );
}

export function NewPromotionCode({ couponId, ...opening }: Opening & { couponId?: string }) {
  const write = useWrite();
  const [draft, setDraft] = useState<PromotionCodeDraft>(() => emptyPromotionCode(couponId));
  const change = (patch: Partial<PromotionCodeDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const body = promotionCodeBody(draft);

  return (
    <ActionDialog
      {...opening}
      permission={PERMISSION}
      title="New promotion code"
      size="md"
      confirmLabel="Create code"
      successMessage="Promotion code created"
      ready={body !== null}
      onOpen={() => setDraft(emptyPromotionCode(couponId))}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (body) await createAdminPromotionCode(write(idempotencyKey), { ...body, reason });
      }}
    >
      <FieldGroup title="Code">
        {couponId ? null : <CouponPicker value={draft.couponId} onChange={(coupon) => change({ couponId: coupon?.id ?? "" })} />}
        <Field.Root>
          <Field.Label>Code (optional)</Field.Label>
          <Input
            value={draft.code}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => change({ code: event.target.value.toUpperCase() })}
          />
          <Field.HelperText>{CODE_HELP} Stripe makes one if this is empty.</Field.HelperText>
        </Field.Root>
      </FieldGroup>
      <FieldGroup title="Limits">
        <Grid templateColumns={TWO_COLUMNS} gap="3">
          <Field.Root>
            <Field.Label>Redemption limit</Field.Label>
            <Input
              inputMode="numeric"
              placeholder="No limit"
              value={draft.maxRedemptions}
              onChange={(event) => change({ maxRedemptions: event.target.value })}
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Expires on</Field.Label>
            <Input type="date" min={tomorrow()} value={draft.expiresOn} onChange={(event) => change({ expiresOn: event.target.value })} />
          </Field.Root>
        </Grid>
        <Checkbox checked={draft.firstTimeOnly} onCheckedChange={(firstTimeOnly) => change({ firstTimeOnly })}>
          First purchase only
        </Checkbox>
      </FieldGroup>
    </ActionDialog>
  );
}

export function DeactivateCode({ code, ...opening }: Opening & { code: AdminPromotionCode }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission={PERMISSION}
      title="Deactivate code"
      description={code.code}
      confirmLabel="Deactivate"
      successMessage="Code deactivated"
      destructive
      consequences={["Nobody can use it from now on.", "Discounts already given stay."]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        await deactivateAdminPromotionCode(write(idempotencyKey), code.id, reason);
      }}
    />
  );
}

export function DeleteCoupon({ coupon, onDeleted, ...opening }: Opening & { coupon: AdminCoupon; onDeleted?(): void }) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission={PERMISSION}
      title="Delete coupon"
      description={coupon.name ?? coupon.id}
      confirmLabel="Delete coupon"
      successMessage="Coupon deleted"
      destructive
      confirmText={coupon.id}
      consequences={[
        "It and its promotion codes cannot be used again.",
        "Existing subscriptions keep the discount.",
        "This cannot be undone.",
      ]}
      onSubmit={async ({ reason, idempotencyKey }) => {
        await deleteAdminCoupon(write(idempotencyKey), coupon.id, reason);
        onDeleted?.();
      }}
    />
  );
}
