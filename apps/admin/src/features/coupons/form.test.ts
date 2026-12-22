import { describe, expect, test } from "bun:test";
import { couponBody, EMPTY_COUPON, emptyPromotionCode, promotionCodeBody } from "./form";

const percent = { ...EMPTY_COUPON, name: "Launch", value: "20" };

describe("couponBody", () => {
  test("turns dollars into cents without rounding drift", () => {
    expect(couponBody({ ...percent, kind: "amount", value: "19.99" })?.discount).toEqual({
      type: "amount",
      amountCents: 1999,
    });
  });

  test("refuses a discount Stripe would not take", () => {
    expect(couponBody({ ...percent, value: "101" })).toBeNull();
    expect(couponBody({ ...percent, value: "0" })).toBeNull();
    expect(couponBody({ ...percent, kind: "amount", value: "1.999" })).toBeNull();
  });

  test("asks for months only on a repeating coupon", () => {
    expect(couponBody({ ...percent, duration: "repeating" })).toBeNull();
    expect(couponBody({ ...percent, duration: "repeating", months: "3" })?.durationInMonths).toBe(3);
    expect(couponBody({ ...percent, duration: "forever", months: "3" })?.durationInMonths).toBeUndefined();
  });

  test("does not drop a redemption limit it cannot read", () => {
    expect(couponBody({ ...percent, maxRedemptions: "ten" })).toBeNull();
    expect(couponBody(percent)?.maxRedemptions).toBeUndefined();
  });
});

describe("promotionCodeBody", () => {
  test("needs a coupon and a usable code", () => {
    expect(promotionCodeBody(emptyPromotionCode())).toBeNull();
    expect(promotionCodeBody({ ...emptyPromotionCode("co_1"), code: "no spaces" })).toBeNull();
    expect(promotionCodeBody(emptyPromotionCode("co_1"))).toMatchObject({ couponId: "co_1", code: undefined });
  });
});
