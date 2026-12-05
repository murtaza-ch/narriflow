import type { StudioOperationResult } from "./studio-editing-session";

/** Server reads that wait on the cloud holding the Studio's edits give up after this long. */
export const CHECKPOINT_TIMEOUT_MS = 6_000;

export const UNSAVED_IN_ANOTHER_TAB_COPY = "Unsaved changes in another tab. Take over here or save there.";

/** `message` is set only when the cause has copy of its own; otherwise the caller says what it could not do. */
export type CloudCheckpoint = { ok: true } | { ok: false; message?: string };

/**
 * Waits for the cloud to hold the Studio's edits, but never longer than the timeout, so a caller that
 * reads them on the server (duplicate, title ideas, create clip, image generation, emoji tagging) is not
 * held by an offline or failing save. The save itself keeps going.
 */
export async function checkpointCloudWithin(
  checkpoint: () => Promise<StudioOperationResult>,
  timeoutMs: number = CHECKPOINT_TIMEOUT_MS,
): Promise<CloudCheckpoint> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<StudioOperationResult | null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const result = await Promise.race([checkpoint(), timedOut]);
    if (result?.kind === "cloud-current") return { ok: true };
    if (result?.kind === "cloud-blocked" && result.reason === "unsaved-in-another-tab") {
      return { ok: false, message: UNSAVED_IN_ANOTHER_TAB_COPY };
    }
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Why Save did not finish. The Device Draft is only called safe while this browser can hold one. */
export function saveFailureCopy(result: StudioOperationResult, deviceDraftDegraded: boolean): string {
  if (result.kind === "cloud-blocked" && result.reason === "unsaved-in-another-tab") {
    return UNSAVED_IN_ANOTHER_TAB_COPY;
  }
  const lead =
    result.kind === "cloud-blocked" && result.reason === "semantic-rejection"
      ? "Correct the rejected edit and save again."
      : "Narriflow could not make this revision current yet.";
  return `${lead} ${deviceDraftDegraded ? "Keep this tab open until it saves." : "Your device draft is safe."}`;
}
