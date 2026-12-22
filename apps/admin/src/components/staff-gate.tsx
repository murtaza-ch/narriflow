/**
 * Sign-in and the staff check. Nothing inside renders until the API has said
 * who the signed-in person is and what they may do.
 */
import { ClerkFailed, ClerkProvider, SignIn, useAuth, useClerk } from "@clerk/react";
import { isApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useCallback, useEffect, useSyncExternalStore } from "react";
import { useApp } from "../lib/app-context";
import { StaffProvider } from "../lib/staff";
import { staffSessionQueryOptions } from "../lib/staff-session";
import { ClerkStepUpProvider } from "../lib/step-up";
import { CopyableId } from "./copyable-id";
import { GateLoading, GateMessage, GateScreen } from "./gate-screen";

export interface AccountActions {
  signOut(): void;
  manageAccount(): void;
}

type Render = (actions: AccountActions) => ReactNode;

/** Staff are added in the dashboard, so the card names it and offers no sign-up. */
const SIGN_IN_TEXT = {
  signIn: { start: { title: "Sign in to Narriflow admin", subtitle: "Use your staff account" } },
};
const SIGN_IN_ONLY = { elements: { footerAction: { display: "none" } } };

/** Clerk's own dialogs take the product's colours. */
const APPEARANCE = {
  variables: {
    colorPrimary: "var(--chakra-colors-brand-solid)",
    colorPrimaryForeground: "var(--chakra-colors-brand-contrast)",
    colorBackground: "var(--chakra-colors-bg-panel)",
    colorForeground: "var(--chakra-colors-fg)",
    colorMutedForeground: "var(--chakra-colors-fg-muted)",
    colorInput: "var(--chakra-colors-bg-subtle)",
    colorInputForeground: "var(--chakra-colors-fg)",
    colorNeutral: "var(--chakra-colors-fg)",
    colorDanger: "var(--chakra-colors-danger-fg)",
    fontFamily: "var(--chakra-fonts-body)",
  },
};

export function StaffGate({ children }: { children: Render }) {
  const { env } = useApp();
  return (
    <ClerkProvider publishableKey={env.clerkPublishableKey} telemetry={false} afterSignOutUrl="/" appearance={APPEARANCE} localization={SIGN_IN_TEXT}>
      <ClerkFailed>
        <GateMessage
          title="Sign-in is unavailable"
          actions={<Button onClick={() => window.location.reload()}>Reload</Button>}
        >
          <p>The sign-in service did not load. Check your connection, then reload.</p>
        </GateMessage>
      </ClerkFailed>
      <SignedInGate>{children}</SignedInGate>
    </ClerkProvider>
  );
}

function SignedInGate({ children }: { children: Render }) {
  const { runtime } = useApp();
  const { isLoaded, userId } = useAuth();
  const clerk = useClerk();

  useEffect(() => {
    if (isLoaded) runtime.setIdentity(userId ?? null);
  }, [isLoaded, userId, runtime]);

  // Queries may start only once the runtime holds the same user as Clerk.
  const subscribe = useCallback((notify: () => void) => runtime.scope.subscribe(notify), [runtime]);
  const identity = useSyncExternalStore(subscribe, () => runtime.scope.snapshot().userId);

  if (!isLoaded) {
    // ClerkFailed has its own screen; this one covers only the wait.
    return clerk.status === "error" ? null : <GateLoading />;
  }
  if (!userId) {
    return (
      <GateScreen>
        <SignIn routing="hash" withSignUp={false} appearance={SIGN_IN_ONLY} fallbackRedirectUrl={window.location.href} />
      </GateScreen>
    );
  }
  if (identity !== userId) return <GateLoading />;

  return (
    <StaffCheck
      userId={userId}
      actions={{ signOut: () => void clerk.signOut(), manageAccount: () => clerk.openUserProfile() }}
    >
      {children}
    </StaffCheck>
  );
}

function StaffCheck({ userId, actions, children }: { userId: string; actions: AccountActions; children: Render }) {
  const { env, runtime } = useApp();
  const session = useQuery(staffSessionQueryOptions(runtime.transport.identity({ userId }), userId));
  const error = isApiError(session.error) ? session.error : null;
  const signOut = (
    <Button variant="outline" onClick={actions.signOut}>
      Sign out
    </Button>
  );

  // A refusal wins over a session already held: access can be taken away.
  if (error?.status === 403) {
    return (
      <GateMessage title="No staff access" actions={signOut}>
        <p>This account cannot use the admin dashboard. Ask an owner to add you, or sign in with another account.</p>
      </GateMessage>
    );
  }
  if (error?.status === 401) {
    return (
      <GateMessage title="Sign in again" actions={signOut}>
        <p>Your session was not accepted. Sign out, then sign in again.</p>
      </GateMessage>
    );
  }
  if (!session.data) {
    if (!session.error) return <GateLoading />;
    return (
      <GateMessage
        title="The API is not available"
        actions={
          <>
            <Button onClick={() => void session.refetch()} loading={session.isFetching}>
              Retry
            </Button>
            {signOut}
          </>
        }
      >
        <p>{error?.message ?? "The server sent an answer this dashboard cannot read."}</p>
        <p>API: {env.apiUrl}</p>
        {error?.requestId ? <CopyableId value={error.requestId} label="request ID" /> : null}
      </GateMessage>
    );
  }

  return (
    <StaffProvider session={session.data}>
      <ClerkStepUpProvider>{children(actions)}</ClerkStepUpProvider>
    </StaffProvider>
  );
}
