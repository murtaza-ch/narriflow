import { Stack, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import type { AdminCoupon, AdminPromotionCode } from "@narriflow/validators/admin/coupons";
import { Link } from "@tanstack/react-router";
import { discountAmount, discountDuration } from "../../components/billing/discount";
import { CopyableId } from "../../components/copyable-id";
import { DetailDrawer, TechnicalDetails } from "../../components/detail-drawer";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { useCan } from "../../lib/staff";
import { DeactivateCode, DeleteCoupon, NewPromotionCode } from "./actions";
import { CodeStatusBadge, CouponStatusBadge, dateText, Redeemed, restrictions } from "./labels";

/** Stripe is read a page at a time, so a linked record may be on another page. */
const Missing = () => (
  <Text fontSize="13px" color="fg.muted">
    This is not on the page shown. Search for it to open it.
  </Text>
);

/** What it takes off, in the size of a key number. */
function Discount({ record }: { record: AdminCoupon | AdminPromotionCode }) {
  return (
    <Stack gap="0">
      <Text fontSize="26px" lineHeight="32px" fontWeight="600" letterSpacing="-0.02em" fontVariantNumeric="tabular-nums">
        {discountAmount(record)}
      </Text>
      <Text fontSize="13px" lineHeight="20px" color="fg.muted">
        {record.duration === "repeating" ? `For ${discountDuration(record).toLowerCase()}` : discountDuration(record)}
      </Text>
    </Stack>
  );
}

export function CouponDrawer({ open, coupon, onClose }: { open: boolean; coupon: AdminCoupon | undefined; onClose(): void }) {
  const canManage = useCan("coupons.manage");
  return (
    <DetailDrawer
      open={open}
      title={coupon?.name ?? coupon?.id ?? "Coupon"}
      status={coupon ? <CouponStatusBadge coupon={coupon} /> : null}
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
          <Discount record={coupon} />
          <PropertyList>
            <Property label="Redeemed">
              <Redeemed record={coupon} align="start" />
            </Property>
            <Property label="Expires">{dateText(coupon.redeemBy)}</Property>
            <Property label="Created">
              <RelativeTime value={coupon.createdAt} />
            </Property>
          </PropertyList>
          <Button asChild size="sm" variant="outline" alignSelf="flex-start">
            <Link to="/coupons" search={{ coupon: coupon.id }}>
              See its promotion codes
            </Link>
          </Button>
          <TechnicalDetails>
            <PropertyList>
              <Property label="Coupon ID">
                <CopyableId value={coupon.id} label="coupon ID" />
              </Property>
            </PropertyList>
          </TechnicalDetails>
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
      status={code ? <CodeStatusBadge status={code.status} /> : null}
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
        <>
          <Discount record={code} />
          <PropertyList>
            <Property label="Code">
              <CopyableId value={code.code} label="code" />
            </Property>
            <Property label="Coupon">{code.couponName ?? code.couponId}</Property>
            <Property label="Redeemed">
              <Redeemed record={code} align="start" />
            </Property>
            <Property label="Restrictions">{restrictions(code) ?? "None"}</Property>
            <Property label="Expires">{dateText(code.expiresAt)}</Property>
            <Property label="Created">
              <RelativeTime value={code.createdAt} />
            </Property>
          </PropertyList>
          <TechnicalDetails>
            <PropertyList>
              <Property label="Code ID">
                <CopyableId value={code.id} label="promotion code ID" />
              </Property>
              <Property label="Coupon ID">
                <CopyableId value={code.couponId} label="coupon ID" />
              </Property>
            </PropertyList>
          </TechnicalDetails>
        </>
      ) : (
        <Missing />
      )}
    </DetailDrawer>
  );
}
