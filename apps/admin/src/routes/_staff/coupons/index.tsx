import { adminCouponsListQuery, adminPromotionCodesListQuery } from "@narriflow/validators/admin/coupons";
import { parseAdminListSearch } from "@narriflow/validators/admin/list";
import { createFileRoute } from "@tanstack/react-router";
import { Coupons } from "../../../features/coupons/list";

/** Two lists on one page: promotion codes, and coupons behind `?tab=coupons`. */
interface CouponsSearch {
  tab?: "coupons";
  open?: string;
  q?: string;
  cursor?: string;
  limit?: number;
  active?: boolean;
  coupon?: string;
}

export const Route = createFileRoute("/_staff/coupons/")({
  validateSearch: (search: Record<string, unknown>): CouponsSearch => {
    const tab = search.tab === "coupons" ? ("coupons" as const) : undefined;
    const list = tab
      ? parseAdminListSearch(adminCouponsListQuery, search)
      : parseAdminListSearch(adminPromotionCodesListQuery, search);
    return {
      ...list,
      ...(tab ? { tab } : {}),
      ...(typeof search.open === "string" && search.open ? { open: search.open } : {}),
    } as CouponsSearch;
  },
  component: Coupons,
});
