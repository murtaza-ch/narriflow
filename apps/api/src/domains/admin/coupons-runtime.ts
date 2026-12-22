import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { createAdminCoupons } from "@narriflow/services/admin/coupons";
import { billingService } from "@narriflow/services/billing.service";
import type { ApiConfig } from "../../config";
import type { CouponsRouteDeps } from "./coupons";

export function createCouponsRouteDeps(_config: ApiConfig): CouponsRouteDeps {
  return { coupons: createAdminCoupons(() => billingService.providerClient()), actions: adminActions };
}
