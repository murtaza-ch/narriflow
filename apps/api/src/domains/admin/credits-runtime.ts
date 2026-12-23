import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { readAdminCreditDays } from "@narriflow/services/admin/credit-days";
import { createAdminCredits } from "@narriflow/services/admin/credits";
import type { ApiConfig } from "../../config";
import type { CreditsRouteDeps } from "./credits";

export function createCreditsRouteDeps(_config: ApiConfig): CreditsRouteDeps {
  return { credits: createAdminCredits({ actions: adminActions }), creditDays: readAdminCreditDays };
}
