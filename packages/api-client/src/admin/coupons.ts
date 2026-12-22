import type { CouponsRoutes } from "@narriflow/api/types/admin-coupons";
import {
  type AdminCouponsListQuery,
  type AdminCreateCouponInput,
  type AdminCreatePromotionCodeInput,
  type AdminPromotionCodesListQuery,
  adminCouponsListQuery,
} from "@narriflow/validators/admin/coupons";
import { ADMIN_LIST_MAX_LIMIT, adminSearchParams } from "@narriflow/validators/admin/list";
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { ApiTransport, BoundTransport, IdentityScope } from "../core";
import { createRpcClient } from "../rpc";
import { adminKey } from ".";
import { type AdminWrite, type AdminWriteRequest, adminWrite } from "./write";

function couponsClient(transport: BoundTransport) {
  return createRpcClient<CouponsRoutes>(transport).admin.coupons;
}

export function adminCouponListOptions(transport: ApiTransport, scope: IdentityScope, query: AdminCouponsListQuery) {
  const client = couponsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "coupons", "list", { coupons: query }),
    queryFn: async ({ signal }) =>
      (await client.$get({ query: adminSearchParams(query) }, { init: { signal } })).json(),
    placeholderData: keepPreviousData,
  });
}

/** Coupons to choose from, newest first. Stripe cannot leave out the expired ones, so a page may hold few that work. */
export function adminCouponChoicesOptions(transport: ApiTransport, scope: IdentityScope) {
  const client = couponsClient(transport.identity(scope));
  return infiniteQueryOptions({
    queryKey: adminKey(scope, "coupons", "list", { choices: true }),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam, signal }) =>
      (
        await client.$get(
          { query: adminSearchParams(adminCouponsListQuery.parse({ limit: ADMIN_LIST_MAX_LIMIT, cursor: pageParam })) },
          { init: { signal } },
        )
      ).json(),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

export function adminPromotionCodeListOptions(
  transport: ApiTransport,
  scope: IdentityScope,
  query: AdminPromotionCodesListQuery,
) {
  const client = couponsClient(transport.identity(scope));
  return queryOptions({
    queryKey: adminKey(scope, "coupons", "list", { codes: query }),
    queryFn: async ({ signal }) =>
      (await client.codes.$get({ query: adminSearchParams(query) }, { init: { signal } })).json(),
    placeholderData: keepPreviousData,
  });
}

const write = <Result>(
  context: AdminWrite,
  send: (client: ReturnType<typeof couponsClient>, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
) => adminWrite(context, ["coupons"], (client, request) => send(couponsClient(client), request));

export const createAdminCoupon = (context: AdminWrite, json: AdminCreateCouponInput) =>
  write(context, (client, options) => client.$post({ json }, options));

export const createAdminPromotionCode = (
  context: AdminWrite,
  json: AdminCreatePromotionCodeInput,
) => write(context, (client, options) => client.codes.$post({ json }, options));

export const deactivateAdminPromotionCode = (context: AdminWrite, id: string, reason: string) =>
  write(context, (client, options) =>
    client.codes[":id"].deactivate.$post({ param: { id }, json: { reason } }, options),
  );

export const deleteAdminCoupon = (context: AdminWrite, id: string, reason: string) =>
  write(context, (client, options) => client[":id"].delete.$post({ param: { id }, json: { reason } }, options));
