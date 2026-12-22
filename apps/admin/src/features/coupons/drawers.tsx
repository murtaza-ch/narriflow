import { Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import type { AdminCoupon, AdminPromotionCode } from "@narriflow/validators/admin/coupons";
import { Link } from "@tanstack/react-router";
import { discountAmount, discountDuration } from "../../components/billing/discount";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer } from "../../components/detail-drawer";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useCan } from "../../lib/staff";
import { DeactivateCode, DeleteCoupon, NewPromotionCode } from "./actions";
import { CodeStatusBadge, CouponStatusBadge, dateText, redemptions, restrictions } from "./labels";

/** Stripe is read a page at a time, so a linked record may be on another page. */
const Missing = () => (
  <Text fontSize="13px" color="fg.muted">
    This is not on the page shown. Search for it to open it.
  </Text>
);

export function CouponDrawer({ open, coupon, onClose }: { open: boolean; coupon: AdminCoupon | undefined; onClose(): void }) {
  const canManage = useCan("coupons.manage");
  return (
    <DetailDrawer
      open={open}
      title={coupon?.name ?? coupon?.id ?? "Coupon"}
      onClose={onClose}
      footer={
        coupon && canManage ? (
          <>
            {coupon.valid ? (
              <NewPromotionCode couponId={coupon.id} trigger={<Button size="sm">New promotion code</Button>} />
            ) : null}
            <DeleteCoupon
              coupon={coupon}
              onDeleted={onClose}
              trigger={
                <Button size="sm" variant="outline" colorPalette="danger">
                  Delete coupon
                </Button>
              }
            />
          </>
        ) : null
      }
    >
      {coupon ? (
        <>
          <PropertyList>
            <Property label="Status">
              <CouponStatusBadge coupon={coupon} />
            </Property>
            <Property label="Discount">{discountAmount(coupon)}</Property>
            <Property label="Lasts">{discountDuration(coupon)}</Property>
            <Property label="Redemptions">{redemptions(coupon)}</Property>
            <Property label="Redeem by">{dateText(coupon.redeemBy)}</Property>
            <Property label="Created">
              <RelativeTime value={coupon.createdAt} />
            </Property>
            <Property label="Coupon ID">
              <CopyableId value={coupon.id} label="coupon ID" />
            </Property>
          </PropertyList>
          <Button asChild size="sm" variant="ghost" alignSelf="flex-start">
            <Link to="/coupons" search={{ coupon: coupon.id }}>
              See its promotion codes
            </Link>
          </Button>
        </>
      ) : (
        <Missing />
      )}
    </DetailDrawer>
  );
}

export function CodeDrawer({ open, code, onClose }: { open: boolean; code: AdminPromotionCode | undefined; onClose(): void }) {
  const canManage = useCan("coupons.manage");
  return (
    <DetailDrawer
      open={open}
      title={code?.code ?? "Promotion code"}
      onClose={onClose}
      footer={
        code && canManage && code.status === "active" ? (
          <DeactivateCode
            code={code}
            trigger={
              <Button size="sm" variant="outline" colorPalette="danger">
                Deactivate
              </Button>
            }
          />
        ) : null
      }
    >
      {code ? (
        <PropertyList>
          <Property label="Code">
            <CopyableId value={code.code} label="code" />
          </Property>
          <Property label="Status">
            <CodeStatusBadge status={code.status} />
          </Property>
          <Property label="Discount">{discountAmount(code)}</Property>
          <Property label="Lasts">{discountDuration(code)}</Property>
          <Property label="Coupon">{code.couponName ?? code.couponId}</Property>
          <Property label="Redemptions">{redemptions(code)}</Property>
          <Property label="Restrictions">{restrictions(code)}</Property>
          <Property label="Expires">{dateText(code.expiresAt)}</Property>
          <Property label="Created">
            <RelativeTime value={code.createdAt} />
          </Property>
          <Property label="Code ID">
            <CopyableId value={code.id} label="promotion code ID" />
          </Property>
        </PropertyList>
      ) : (
        <Missing />
      )}
    </DetailDrawer>
  );
}
