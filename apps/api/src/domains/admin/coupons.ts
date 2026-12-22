import type { AdminActions } from "@narriflow/services/admin/admin-action-runtime";
import type { AdminCoupons } from "@narriflow/services/admin/coupons";
import {
  adminCouponReasonInput,
  adminCouponsListQuery,
  adminCreateCouponInput,
  adminCreatePromotionCodeInput,
  adminPromotionCodesListQuery,
} from "@narriflow/validators/admin/coupons";
import { z } from "zod";
import { adminActionRequest } from "../../http/admin";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";

const read = { kind: "staff", permission: "platform.read" } as const;
const manage = <const Audit extends string>(audit: Audit) =>
  ({ kind: "staff", permission: "coupons.manage", audit }) as const;

export const couponsAdmission = {
  "GET /admin/coupons": read,
  "GET /admin/coupons/codes": read,
  "POST /admin/coupons": manage("coupon.create"),
  "POST /admin/coupons/codes": manage("coupon.create_code"),
  "POST /admin/coupons/codes/:id/deactivate": manage("coupon.deactivate_code"),
  "POST /admin/coupons/:id/delete": manage("coupon.delete"),
} as const satisfies AdmissionTable;

/** Services the coupons routes call. `coupons-runtime.ts` supplies the production instances. */
export interface CouponsRouteDeps {
  coupons: AdminCoupons;
  actions: AdminActions;
}

/** Stripe ids, not UUIDs. */
const stripeIdParam = z.object({ id: z.string().min(1).max(100) });

export function createCouponsRoutes({ coupons, actions }: CouponsRouteDeps) {
  return createRouteApp(couponsAdmission)
    .get("/admin/coupons", validate("query", adminCouponsListQuery), async (c) =>
      c.json(await coupons.listCoupons(c.req.valid("query"))),
    )
    .get("/admin/coupons/codes", validate("query", adminPromotionCodesListQuery), async (c) =>
      c.json(await coupons.listCodes(c.req.valid("query"))),
    )
    .post("/admin/coupons", validate("json", adminCreateCouponInput), async (c) => {
      const input = c.req.valid("json");
      const request = adminActionRequest(c, { target: { type: "coupon", id: "new" }, input, reason: input.reason });
      return c.json(
        await actions.provider(request, async (auditEventId) => {
          const result = await coupons.createCoupon(input, auditEventId);
          return { result, targetId: result.couponId, changes: { name: input.name, code: result.code } };
        }),
      );
    })
    .post("/admin/coupons/codes", validate("json", adminCreatePromotionCodeInput), async (c) => {
      const input = c.req.valid("json");
      const request = adminActionRequest(c, { target: { type: "coupon", id: input.couponId }, input, reason: input.reason });
      return c.json(
        await actions.provider(request, async (auditEventId) => {
          const result = await coupons.createCode(input, auditEventId);
          return { result, changes: { code: result.code } };
        }),
      );
    })
    .post(
      "/admin/coupons/codes/:id/deactivate",
      validate("param", stripeIdParam),
      validate("json", adminCouponReasonInput),
      async (c) => {
        const { id } = c.req.valid("param");
        const { reason } = c.req.valid("json");
        const request = adminActionRequest(c, { target: { type: "coupon", id }, input: {}, reason });
        return c.json(
          await actions.provider(request, async (auditEventId) => {
            const result = await coupons.deactivateCode(id, auditEventId);
            return { result, changes: { code: result.code } };
          }),
        );
      },
    )
    .post(
      "/admin/coupons/:id/delete",
      validate("param", stripeIdParam),
      validate("json", adminCouponReasonInput),
      async (c) => {
        const { id } = c.req.valid("param");
        const { reason } = c.req.valid("json");
        const request = adminActionRequest(c, { target: { type: "coupon", id }, input: {}, reason });
        return c.json(
          await actions.provider(request, async (auditEventId) => ({
            result: await coupons.deleteCoupon(id, auditEventId),
          })),
        );
      },
    );
}

export type CouponsRoutes = ReturnType<typeof createCouponsRoutes>;
