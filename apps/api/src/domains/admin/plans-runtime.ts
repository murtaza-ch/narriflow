import { adminPlans } from "@narriflow/services/admin/plans";
import type { ApiConfig } from "../../config";
import type { PlansRouteDeps } from "./plans";

export function createPlansRouteDeps(_config: ApiConfig): PlansRouteDeps {
  return { plans: adminPlans };
}
