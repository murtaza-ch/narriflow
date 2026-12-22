import { getToken } from "@clerk/react";
import {
  type ApiRuntime,
  type BoundTransport,
  createApiRuntime,
} from "@narriflow/api-client";

/**
 * One runtime per tab. Admin calls are identity-only (no Workspace header), so
 * nothing is persisted and there is no Workspace hint.
 */
export function createAdminRuntime(apiUrl: string): ApiRuntime {
  return createApiRuntime({
    baseUrl: apiUrl,
    getToken: (options) => getToken(options),
    hintStorage: null,
  });
}

/**
 * The transport for the signed-in user, or null before sign-in is known. Route
 * loaders use it to prefetch: on a first load it is null and the page's own
 * queries fetch once the staff gate has passed.
 */
export function signedInClient(runtime: ApiRuntime): BoundTransport | null {
  const { userId } = runtime.scope.snapshot();
  return userId ? runtime.transport.identity({ userId }) : null;
}
