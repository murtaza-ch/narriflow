import type { SubscriptionsRoutes } from "@narriflow/api/types/admin-subscriptions";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminApplyCouponInput,
  AdminBillingReasonInput,
  AdminFreePlanEndDateInput,
  AdminPlanConfirmInput,
  AdminPlanQuoteInput,
  AdminRefundInput,
  AdminStartFreePlanInput,
  AdminSubscriptionInput,
  AdminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function subscriptionsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<SubscriptionsRoutes>(transport.identity(scope)).admin.subscriptions;
}

export function adminSubscriptionListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminSubscriptionsListQuery,
) {
  const client = subscriptionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "list", query),
    queryFn: async ({ signal }) => {
      const response = await client.$get({ query: adminSearchParams(query) }, { init: { signal } });
      return response.json();
    },
    placeholderData: keepPreviousData,
  });
}

export function adminSubscriptionSummaryOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = subscriptionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { part: "summary" }),
    queryFn: async ({ signal }) => (await client.summary.$get({}, { init: { signal } })).json(),
  });
}

export function adminWorkspaceBillingOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = subscriptionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId }),
    queryFn: async ({ signal }) =>
      (await client[":workspaceId"].$get({ param: { workspaceId } }, { init: { signal } })).json(),
  });
}

/** Read from Stripe, apart from what PostgreSQL holds. */
export function adminLiveSubscriptionOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = subscriptionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "live" }),
    queryFn: async ({ signal }) =>
      (await client[":workspaceId"].live.$get({ param: { workspaceId } }, { init: { signal } })).json(),
  });
}

export function adminPaymentsOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = subscriptionsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "payments" }),
    queryFn: async ({ signal }) =>
      (await client[":workspaceId"].payments.$get({ param: { workspaceId } }, { init: { signal } })).json(),
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminSubscriptionWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

type Client = ReturnType<typeof subscriptionsClient>[":workspaceId"];

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminSubscriptionWrite,
  send: (client: Client, options: { headers: Record<string, string> }) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(subscriptionsClient(transport, scope)[":workspaceId"], {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // Also after a failure: Stripe may already have changed.
    await invalidateAdmin(queryClient, scope, "subscriptions", "workspaces", "audit");
  }
}

export const reconcileAdminBilling = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminBillingReasonInput,
) => write(context, (client, options) => client.reconcile.$post({ param: { workspaceId }, json }, options));

export const cancelAdminSubscriptionAtPeriodEnd = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client.cancel.$post({ param: { workspaceId }, json }, options));

export const resumeAdminSubscription = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client.resume.$post({ param: { workspaceId }, json }, options));

export const cancelAdminSubscriptionNow = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client["cancel-now"].$post({ param: { workspaceId }, json }, options));

export const applyAdminCoupon = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminApplyCouponInput,
) => write(context, (client, options) => client.coupons.$post({ param: { workspaceId }, json }, options));

export const quoteAdminPlanChange = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminPlanQuoteInput,
) => write(context, (client, options) => client["plan-quote"].$post({ param: { workspaceId }, json }, options));

export const confirmAdminPlanChange = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminPlanConfirmInput,
) => write(context, (client, options) => client.plan.$post({ param: { workspaceId }, json }, options));

export const startAdminFreePlan = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminStartFreePlanInput,
) => write(context, (client, options) => client["free-plan"].$post({ param: { workspaceId }, json }, options));

export const changeAdminFreePlanEnd = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminFreePlanEndDateInput,
) => write(context, (client, options) => client["free-plan"]["end-date"].$post({ param: { workspaceId }, json }, options));

export const endAdminFreePlan = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client["free-plan"].end.$post({ param: { workspaceId }, json }, options));

export const refundAdminPayment = (
  context: AdminSubscriptionWrite,
  workspaceId: string,
  json: AdminRefundInput,
) => write(context, (client, options) => client.refunds.$post({ param: { workspaceId }, json }, options));
