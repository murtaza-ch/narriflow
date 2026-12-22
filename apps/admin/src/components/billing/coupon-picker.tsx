import { Field, Text } from "@chakra-ui/react";
import { adminCouponChoicesOptions } from "@narriflow/api-client/admin/coupons";
import { Button } from "@narriflow/ui/components/button";
import { Select } from "@narriflow/ui/components/select";
import type { AdminCoupon } from "@narriflow/validators/admin/coupons";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useAdminApi } from "../../lib/use-admin-api";
import { describeDiscount } from "./discount";

/** Mounted with the open dialog, so coupons are read only then. */
export function CouponPicker({ value, onChange }: { value: string; onChange(coupon: AdminCoupon | null): void }) {
  const { transport, scope } = useAdminApi();
  const result = useInfiniteQuery(adminCouponChoicesOptions(transport, scope));
  const coupons = (result.data?.pages ?? []).flatMap((page) => page.items).filter((coupon) => coupon.valid);
  return (
    <Field.Root required invalid={Boolean(result.error)}>
      <Field.Label>Coupon</Field.Label>
      <Select
        ariaLabel="Coupon"
        placeholder={result.isPending ? "Loading…" : "Choose a coupon"}
        value={value}
        items={coupons.map((coupon) => ({
          value: coupon.id,
          label: coupon.name ?? coupon.id,
          description: describeDiscount(coupon),
        }))}
        onValueChange={(id) => onChange(coupons.find((coupon) => coupon.id === id) ?? null)}
      />
      {result.error ? <Field.ErrorText>Coupons could not be read from Stripe.</Field.ErrorText> : null}
      {result.hasNextPage ? (
        <Button size="xs" variant="outline" loading={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>
          Show older coupons
        </Button>
      ) : result.data && coupons.length === 0 ? (
        <Text fontSize="12px" color="fg.muted">
          No usable coupons. Create one on the Coupons page.
        </Text>
      ) : null}
    </Field.Root>
  );
}
