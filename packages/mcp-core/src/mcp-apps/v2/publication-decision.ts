type ToolResult = { isError?: boolean; structuredContent?: unknown };

function failureOf(result: ToolResult) {
  const data = result.isError && result.structuredContent && typeof result.structuredContent === "object" ? (result.structuredContent as { data?: unknown }).data : null;
  return data && typeof data === "object" ? data as { error?: unknown; kind?: unknown; message?: unknown } : null;
}

/** Narriflow read the request and refused it, so nothing was done. */
export class ActionRefused extends Error {}

/** The refusal a failed call carries. A busy or unavailable service, and a failure with no kind, say nothing about the outcome. */
export function actionRefusal(result: ToolResult): ActionRefused | null {
  const failure = failureOf(result);
  if (typeof failure?.kind !== "string" || typeof failure.message !== "string") return null;
  // The chosen video is not finished: checked before a post is written, though its kind asks for another try.
  if (failure.error === "publication_media_preparation_failed") return new ActionRefused(failure.message);
  if (failure.kind === "unavailable" || failure.kind === "rate_limited") return null;
  return new ActionRefused(failure.message);
}

export function createPublicationDecision() {
  let state: "prepared" | "pending" | "uncertain" | "scheduled" | "declined" = "prepared";
  return {
    get state() { return state; },
    get canConfirm() { return state === "prepared" || state === "uncertain"; },
    get canDecline() { return state === "prepared"; },
    async decide(accepted: boolean, operation: (markSchedulingAttempted: () => void) => Promise<void>) {
      if (state !== "prepared" && !(accepted && state === "uncertain")) return;
      const alreadyUncertain = state === "uncertain";
      let schedulingAttempted = false;
      state = "pending";
      try {
        await operation(() => { schedulingAttempted = true; });
        state = accepted ? "scheduled" : "declined";
      } catch (error) {
        // A retry can be refused for access before it looks for the earlier post, so only a first refusal settles anything.
        state = alreadyUncertain || schedulingAttempted && !(error instanceof ActionRefused) ? "uncertain" : "prepared";
        throw error;
      }
    },
  };
}

export function isPublicationDeclined(result: ToolResult) {
  return failureOf(result)?.error === "mcp_confirmation_declined";
}
