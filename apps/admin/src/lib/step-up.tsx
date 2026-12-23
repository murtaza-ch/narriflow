/**
 * Risky routes answer 403 `reverification_required`. Clerk then asks for the
 * password or code again and the same call runs once more, with the same
 * idempotency key.
 */
import { useReverification, useSession } from "@clerk/react";
import { isApiErrorCode } from "@narriflow/api-client";
import { isReverificationHint, reverificationError } from "@clerk/shared/authorization-errors";
import { createContext, type ReactNode, useCallback, useContext, useRef } from "react";
import { StepUpError } from "./action-form";
import { canReverify, NO_FACTOR_MESSAGE } from "./reverification-factors";

/**
 * Runs `run`, stepping up if the API asks. `onVerifying` is called while
 * Clerk's own dialog is open: a modal of ours must step aside for it, or its
 * focus trap would make Clerk's unusable.
 */
export type StepUp = <Result>(
  run: () => Promise<Result>,
  onVerifying?: (verifying: boolean) => void,
) => Promise<Result>;

const StepUpContext = createContext<StepUp>((run) => run());

export function useStepUp(): StepUp {
  return useContext(StepUpContext);
}

interface Attempt {
  run: () => Promise<unknown>;
  onVerifying?: (verifying: boolean) => void;
}

export function ClerkStepUpProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const current = useRef(session);
  current.current = session;

  const guarded = useReverification(async ({ run, onVerifying }: Attempt) => {
    try {
      const result = await run();
      onVerifying?.(false);
      return result;
    } catch (error) {
      if (!isApiErrorCode(error, "reverification_required")) {
        onVerifying?.(false);
        throw error;
      }
      const verification = await current.current
        ?.startVerification({ level: "first_factor" })
        // If Clerk cannot say, its dialog opens and reports what it finds.
        .catch(() => null);
      if (verification && !canReverify(verification.supportedFirstFactors)) {
        throw new StepUpError(NO_FACTOR_MESSAGE);
      }
      onVerifying?.(true);
      return reverificationError({ level: "first_factor", afterMinutes: 10 });
    }
  });

  const stepUp = useCallback<StepUp>(
    async <Result,>(run: () => Promise<Result>, onVerifying?: (verifying: boolean) => void) => {
      try {
        const result: unknown = await guarded({ run, onVerifying });
        if (isReverificationHint(result)) {
          throw new StepUpError("Your identity could not be confirmed. Sign out, sign in again and retry.");
        }
        return result as Result;
      } finally {
        onVerifying?.(false);
      }
    },
    [guarded],
  );

  return <StepUpContext.Provider value={stepUp}>{children}</StepUpContext.Provider>;
}
