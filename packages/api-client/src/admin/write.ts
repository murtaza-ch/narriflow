/** Every admin write: one idempotency key, a deadline, and the screens it changes. */
import type { QueryClient } from "@tanstack/query-core";
import { type ApiTransport, type BoundTransport, IDEMPOTENCY_KEY_HEADER, type IdentityScope } from "../core";
import { type AdminResource, invalidateAdmin } from ".";

/** What a mutation needs: where to send it, and which cache to refresh after. */
export interface AdminWrite {
  transport: ApiTransport;
  queryClient: QueryClient;
  scope: IdentityScope;
  idempotencyKey: string;
}

/** Past this a write rejects with a `TimeoutError`: it may or may not have applied. */
export const ADMIN_WRITE_DEADLINE_MS = 60_000;

export interface AdminWriteRequest {
  headers: Record<string, string>;
  init: { signal: AbortSignal };
}

/** `changed` names every resource whose screens show what this changes. `audit` and `staff`, for the last action, always do. */
export async function adminWrite<Result>(
  { transport, queryClient, scope, idempotencyKey }: AdminWrite,
  changed: readonly AdminResource[],
  send: (client: BoundTransport, request: AdminWriteRequest) => Promise<{ json(): Promise<Result> }>,
): Promise<Result> {
  try {
    const response = await send(transport.identity(scope), {
      headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey },
      init: { signal: AbortSignal.timeout(ADMIN_WRITE_DEADLINE_MS) },
    });
    return await response.json();
  } finally {
    // Also after a failure: the change may have landed. Not awaited, so a slow read never holds the dialog.
    void invalidateAdmin(queryClient, scope, "audit", "staff", ...changed);
  }
}
