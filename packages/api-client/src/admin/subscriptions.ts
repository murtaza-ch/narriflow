import type { SubscriptionsRoutes } from "@narriflow/api/types/admin-subscriptions";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type {
  AdminApplyCouponInput,
  AdminBillingAttemptsQuery,
  AdminBillingReasonInput,
  AdminBillingTransitionsQuery,
  AdminBillingWebhooksQuery,
  AdminFreePlanEndDateInput,
  AdminPaymentsQuery,
  AdminPlanConfirmInput,
  AdminPlanQuoteInput,
  AdminRefundInput,
  AdminStartFreePlanInput,
  AdminSubscriptionInput,
  AdminSubscriptionsListQuery,
} from "@narriflow/validators/admin/subscriptions";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { type AdminResource, adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function subscriptionsClient(transport: BoundTransport) {
  return createRpcClient<SubscriptionsRoutes>(transport).admin.subscriptions;
}

export function adminSubscriptionListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminSubscriptionsListQuery,
) {
  const client = subscriptionsClient(transport.identity(scope));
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
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { part: "summary" }),
    queryFn: async ({ signal }) => (await client.summary.$get({}, { init: { signal } })).json(),
  });
}

export function adminWorkspaceBillingOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId }),
    queryFn: async ({ signal }) =>
      (await client[":workspaceId"].$get({ param: { workspaceId } }, { init: { signal } })).json(),
  });
}

/** Read from Stripe, apart from what PostgreSQL holds. */
export function adminLiveSubscriptionOptions(transport: ApiTransport, scope: IdentityScope, workspaceId: string) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "live" }),
    queryFn: async ({ signal }) =>
      (await client[":workspaceId"].live.$get({ param: { workspaceId } }, { init: { signal } })).json(),
  });
}

export function adminPaymentsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminPaymentsQuery,
) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "payments", ...query }),
    queryFn: async ({ signal }) =>
      (
        await client[":workspaceId"].payments.$get(
          { param: { workspaceId }, query: adminSearchParams(query) },
          { init: { signal } },
        )
      ).json(),
    placeholderData: keepPreviousData,
  });
}

export function adminBillingTransitionsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminBillingTransitionsQuery,
) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "transitions", ...query }),
    queryFn: async ({ signal }) =>
      (
        await client[":workspaceId"].transitions.$get(
          { param: { workspaceId }, query: adminSearchParams(query) },
          { init: { signal } },
        )
      ).json(),
    placeholderData: keepPreviousData,
  });
}

export function adminBillingAttemptsOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminBillingAttemptsQuery,
) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "attempts", ...query }),
    queryFn: async ({ signal }) =>
      (
        await client[":workspaceId"].attempts.$get(
          { param: { workspaceId }, query: adminSearchParams(query) },
          { init: { signal } },
        )
      ).json(),
    placeholderData: keepPreviousData,
  });
}

export function adminBillingWebhooksOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  workspaceId: string,
  query: AdminBillingWebhooksQuery,
) {
  const client = subscriptionsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "subscriptions", "detail", { workspaceId, part: "webhooks", ...query }),
    queryFn: async ({ signal }) =>
      (
        await client[":workspaceId"].webhooks.$get(
          { param: { workspaceId }, query: adminSearchParams(query) },
          { init: { signal } },
        )
      ).json(),
    placeholderData: keepPreviousData,
  });
}

type Client = ReturnType<typeof subscriptionsClient>[":workspaceId"];

/** A plan moves credits, subscribers per plan, flag audiences, revenue and cost. */
const BILLING = ["subscriptions", "workspaces", "users", "plans", "credits", "metrics", "flags"] as const;

const write = <Result>(
  context: AdminWrite,
  send: (client: Client, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
  changed: readonly AdminResource[] = BILLING,
) =>
  adminWrite(context, changed, (client, request) => send(subscriptionsClient(client)[":workspaceId"], request));

export const reconcileAdminBilling = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminBillingReasonInput,
) => write(context, (client, options) => client.reconcile.$post({ param: { workspaceId }, json }, options));

export const cancelAdminSubscriptionAtPeriodEnd = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client.cancel.$post({ param: { workspaceId }, json }, options));

export const resumeAdminSubscription = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client.resume.$post({ param: { workspaceId }, json }, options));

export const cancelAdminSubscriptionNow = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client["cancel-now"].$post({ param: { workspaceId }, json }, options));

export const applyAdminCoupon = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminApplyCouponInput,
) =>
  // Stripe counts the redemption on the coupon.
  write(context, (client, options) => client.coupons.$post({ param: { workspaceId }, json }, options), [
    ...BILLING,
    "coupons",
  ]);

export const quoteAdminPlanChange = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminPlanQuoteInput,
) =>
  // A quote changes nothing but the audit log.
  write(context, (client, options) => client["plan-quote"].$post({ param: { workspaceId }, json }, options), []);

export const confirmAdminPlanChange = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminPlanConfirmInput,
) => write(context, (client, options) => client.plan.$post({ param: { workspaceId }, json }, options));

export const startAdminFreePlan = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminStartFreePlanInput,
) => write(context, (client, options) => client["free-plan"].$post({ param: { workspaceId }, json }, options));

export const changeAdminFreePlanEnd = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminFreePlanEndDateInput,
) => write(context, (client, options) => client["free-plan"]["end-date"].$post({ param: { workspaceId }, json }, options));

export const endAdminFreePlan = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminSubscriptionInput,
) => write(context, (client, options) => client["free-plan"].end.$post({ param: { workspaceId }, json }, options));

export const refundAdminPayment = (
  context: AdminWrite,
  workspaceId: string,
  json: AdminRefundInput,
) => write(context, (client, options) => client.refunds.$post({ param: { workspaceId }, json }, options));
