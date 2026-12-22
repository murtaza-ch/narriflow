/** The rules of the action dialog, kept apart from its markup. */
import { isReverificationCancelledError } from "@clerk/react/errors";
import { isApiError } from "@narriflow/api-client";

export const REASON_MIN = 10;
export const REASON_MAX = 500;

export function isReasonValid(reason: string): boolean {
  const { length } = reason.trim();
  return length >= REASON_MIN && length <= REASON_MAX;
}

export function canSubmitAction(form: {
  requireReason: boolean;
  reason: string;
  confirmText: string | undefined;
  typed: string;
  /** The extra fields are complete and valid. */
  ready: boolean;
}): boolean {
  if (!form.ready) return false;
  if (form.requireReason && !isReasonValid(form.reason)) return false;
  if (form.confirmText !== undefined && form.typed.trim() !== form.confirmText) return false;
  return true;
}

export interface ActionFailure {
  message: string;
  requestId: string | null;
  /** What it is safe to do next, when that is not obvious. */
  note: string | null;
}

/**
 * Whether the server may have applied the change. It may have after a lost
 * answer, a server error or a call still running; any other answer is a refusal.
 */
export function isOutcomeUnknown(error: unknown): boolean {
  if (isReverificationCancelledError(error)) return false;
  if (!isApiError(error)) return true;
  return error.status === 0 || error.status >= 500 || error.code === "action_in_progress";
}

export function describeActionFailure(error: unknown): ActionFailure {
  if (isReverificationCancelledError(error)) {
    return { message: "Confirm your identity to continue.", requestId: null, note: null };
  }
  if (!isApiError(error)) {
    return {
      message: error instanceof Error ? error.message : "Something went wrong.",
      requestId: null,
      note: null,
    };
  }
  if (error.code === "idempotency_key_reused") {
    return {
      message: "The first attempt may have gone through with the earlier values.",
      requestId: error.requestId,
      note: "Close this dialog and check the audit log before you try again.",
    };
  }
  return {
    message: error.message,
    requestId: error.requestId,
    note: isOutcomeUnknown(error)
      ? "The change may have gone through. Trying again from this dialog cannot apply it twice."
      : null,
  };
}
