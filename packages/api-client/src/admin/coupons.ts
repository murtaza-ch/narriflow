import type { CouponsRoutes } from "@narriflow/api/types/admin-coupons";
import type {
  AdminCouponsListQuery,
  AdminCreateCouponInput,
  AdminCreatePromotionCodeInput,
  AdminPromotionCodesListQuery,
} from "@narriflow/validators/admin/coupons";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import type { QueryClient } from "@tanstack/query-core";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { type ApiTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey, invalidateAdmin } from ".";

function couponsClient(transport: ApiTransport, scope: IdentityScope) {
  return createRpcClient<CouponsRoutes>(transport.identity(scope)).admin.coupons;
}

export function adminCouponListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminCouponsListQuery) {
  const client = couponsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "coupons", "list", { coupons: query }),
    queryFn: async ({ signal }) =>
      (await client.$get({ query: adminSearchParams(query) }, { init: { signal } })).json(),
    placeholderData: keepPreviousData,
  });
}

export function adminPromotionCodeListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminPromotionCodesListQuery,
) {
  const client = couponsClient(transport, scope);
  return queryOptions({
    queryKey: adminKey(scope, "coupons", "list", { codes: query }),
    queryFn: async ({ signal }) =>
      (await client.codes.$get({ query: adminSearchParams(query) }, { init: { signal } })).json(),
    placeholderData: keepPreviousData,
  });
}

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminCouponWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

async function write<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminCouponWrite,
  send: (
    client: ReturnType<typeof couponsClient>,
    options: { headers: Record<string, string> },
  ) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(couponsClient(transport, scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
    });
    return await response.json();
  } finally {
    // Also after a failure: Stripe may already have changed.
    await invalidateAdmin(queryClient, scope, "coupons", "audit");
  }
}

export const createAdminCoupon = (context: AdminCouponWrite, json: AdminCreateCouponInput) =>
  write(context, (client, options) => client.$post({ json }, options));

export const createAdminPromotionCode = (
  context: AdminCouponWrite,
  json: AdminCreatePromotionCodeInput,
) => write(context, (client, options) => client.codes.$post({ json }, options));

export const deactivateAdminPromotionCode = (context: AdminCouponWrite, id: string, reason: string) =>
  write(context, (client, options) =>
    client.codes[":id"].deactivate.$post({ param: { id }, json: { reason } }, options),
  );

export const deleteAdminCoupon = (context: AdminCouponWrite, id: string, reason: string) =>
  write(context, (client, options) => client[":id"].delete.$post({ param: { id }, json: { reason } }, options));
