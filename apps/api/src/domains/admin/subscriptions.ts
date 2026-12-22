import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const subscriptionsAdmission = {} as const satisfies AdmissionTable;

/** Services the subscriptions routes call. `subscriptions-runtime.ts` supplies the production instances. */
export type SubscriptionsRouteDeps = Record<never, never>;

export function createSubscriptionsRoutes(_deps: SubscriptionsRouteDeps) {
  return createRouteApp(subscriptionsAdmission);
}

export type SubscriptionsRoutes = ReturnType<typeof createSubscriptionsRoutes>;
