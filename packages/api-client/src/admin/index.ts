/**
 * The admin dashboard's cache. Its keys share no prefix with the product's, and
 * each resource's queries and mutations live in `./<resource>`. Mutations go
 * through `./write`.
 */
import type { QueryClient } from "@tanstack/query-core";
import { type CanonicalValue, canonicalize, type IdentityScope } from "../core";

export const ADMIN_KEY_ROOT = "nf-admin";

export type AdminResource =
  | "session"
  | "workspaces"
  | "users"
  | "notes"
  | "credits"
  | "plans"
  | "subscriptions"
  | "coupons"
  | "suspensions"
  | "support-sessions"
  | "jobs"
  | "metrics"
  | "announcements"
  | "flags"
  | "staff"
  | "audit"
  | "search";

/** `['nf-admin', userId, resource, 'list' | 'detail', idOrFilters?]`. */
export function adminKey(
  scope: IdentityScope,
  resource: AdminResource,
  kind?: "list" | "detail",
  idOrFilters?: unknown,
): readonly CanonicalValue[] {
  return [
    ADMIN_KEY_ROOT,
    scope.userId,
    resource,
    ...(kind ? [kind] : []),
    ...(idOrFilters === undefined ? [] : [canonicalize(idOrFilters)]),
  ];
}

/**
 * After a mutation: its own resource, `audit`, and whichever of `workspaces`
 * and `users` shows the thing that changed.
 */
export async function invalidateAdmin(
  queryClient: QueryClient,
  scope: IdentityScope,
  ...resources: AdminResource[]
): Promise<void> {
  await Promise.all(
    resources.map((resource) =>
      queryClient.invalidateQueries({ queryKey: adminKey(scope, resource) as unknown[] }),
    ),
  );
}
