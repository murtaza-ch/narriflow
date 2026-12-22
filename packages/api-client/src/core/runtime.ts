import type { QueryClient } from "@tanstack/query-core";
import { ApiError } from "./error";
import { createIntent, type Intent, type IntentKeyOptions } from "./idempotency";
import { bindQueryClientToScope, createApiQueryClient } from "./query-client";
import {
  ApiScope,
  createWorkspaceHintStore,
  type HintStorage,
  type WorkspaceHintStore,
} from "./scope";
import { type SupportSessionCredential, supportScopeUserId } from "./support-session";
import { type ApiTransport, createApiTransport, type GetToken } from "./transport";

export interface ApiRuntimeOptions {
  /** Full API origin (`NEXT_PUBLIC_API_URL` on web). */
  baseUrl: string;
  /** Reads the *latest* session token each call; never cache its result. */
  getToken: GetToken;
  /** Where the selected-Workspace hint lives (localStorage on web). Nothing else is persisted. */
  hintStorage?: HintStorage | null;
  fetch?: typeof fetch;
  /** Navigate to the auth entry (validated return target) on an unrecoverable 401. */
  onAuthenticationFailed?: (error: ApiError) => void;
  /** Run identity bootstrap and require a fresh Workspace choice; never replay the command. */
  onWorkspaceSelectionChanged?: (error: ApiError) => void;
  /**
   * This app instance is a support session: its own cache scope, no stored
   * Workspace hint, no progress sockets and no writes but ending it.
   */
  supportSession?: SupportSessionCredential | null;
  onSupportSessionEnded?: (error: ApiError) => void;
  /** A write was attempted in a support session and never sent. */
  onViewOnlyRefused?: (error: ApiError) => void;
}

/**
 * Everything a client needs, wired once per app instance. Framework-agnostic:
 * web wraps it in a provider, Expo can build the same object with SecureStore
 * or AsyncStorage behind `hintStorage`.
 */
export interface ApiRuntime {
  readonly scope: ApiScope;
  readonly transport: ApiTransport;
  readonly queryClient: QueryClient;
  readonly hints: WorkspaceHintStore;
  /** True in a support session. Features that write or hold a socket stay off. */
  readonly viewOnly: boolean;
  /**
   * The scope user for a signed-in Clerk user: themselves, or the support
   * session this instance belongs to. Compare `scope.userId` against this.
   */
  scopeUserId(userId: string | null): string | null;
  /** Call when the signed-in user is known or changes (`null` on sign-out). Restores that user's hint. */
  setIdentity(userId: string | null): void;
  /** Adopts the Workspace chosen elsewhere (effective bootstrap selection, switcher, another tab). */
  selectWorkspace(workspaceId: string | null): void;
  /** Re-reads the hint (after a `storage` event) and follows it when another tab selected a Workspace. */
  syncHintFromStorage(): void;
  /** A new idempotency intent bound to the current user and Workspace. */
  createIntent<TInput>(options?: Omit<IntentKeyOptions, "scope">): Intent<TInput>;
}

export function createApiRuntime(options: ApiRuntimeOptions): ApiRuntime {
  const scope = new ApiScope();
  const queryClient = createApiQueryClient();
  bindQueryClientToScope(queryClient, scope);
  const support = options.supportSession ?? null;
  const hints = createWorkspaceHintStore(support ? null : (options.hintStorage ?? null));
  const scopeUserId = (userId: string | null) =>
    support && userId !== null ? supportScopeUserId(support.sessionId) : userId;

  // The hint follows the scope: whatever Workspace is in force is the one remembered.
  scope.subscribe(({ userId, workspaceId }, transition) => {
    if (transition.kind === "workspace" && userId !== null && workspaceId !== null) {
      hints.write(userId, workspaceId);
    }
  });

  const transport = createApiTransport({
    baseUrl: options.baseUrl,
    scope,
    getToken: options.getToken,
    fetch: options.fetch,
    onAuthenticationFailed: options.onAuthenticationFailed,
    onWorkspaceSelectionChanged: options.onWorkspaceSelectionChanged,
    supportSessionToken: support?.token,
    onSupportSessionEnded: options.onSupportSessionEnded,
    onViewOnlyRefused: options.onViewOnlyRefused,
  });

  return {
    scope,
    transport,
    queryClient,
    hints,
    viewOnly: support !== null,
    scopeUserId,
    setIdentity(userId) {
      const next = scopeUserId(userId);
      scope.setUser(next);
      if (next !== null) scope.selectWorkspace(hints.read(next));
    },
    selectWorkspace(workspaceId) {
      scope.selectWorkspace(workspaceId);
    },
    syncHintFromStorage() {
      const { userId } = scope.snapshot();
      if (userId === null) return;
      const hint = hints.read(userId);
      if (hint !== null) scope.selectWorkspace(hint);
    },
    createIntent<TInput>(intentOptions: Omit<IntentKeyOptions, "scope"> = {}) {
      return createIntent<TInput>({ ...intentOptions, scope });
    },
  };
}
