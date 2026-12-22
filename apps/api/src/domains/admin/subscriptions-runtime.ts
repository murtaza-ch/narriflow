import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { adminSubscriptions } from "@narriflow/services/admin/subscriptions";
import { billingService } from "@narriflow/services/billing.service";
import type { ApiConfig } from "../../config";
import type { SubscriptionsRouteDeps } from "./subscriptions";

export function createSubscriptionsRouteDeps(_config: ApiConfig): SubscriptionsRouteDeps {
  return {
    subscriptions: adminSubscriptions,
    billing: () => billingService.staffBilling(),
    actions: adminActions,
  };
}
