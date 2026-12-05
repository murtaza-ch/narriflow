import type { StudioOperationResult } from "./studio-editing-session";

/** Server reads that wait on the cloud holding the Studio's edits give up after this long. */
export const CHECKPOINT_TIMEOUT_MS = 6_000;

export const UNSAVED_IN_ANOTHER_TAB_COPY = "Unsaved changes in another tab. Take over here or save there.";
export const EDITING_IN_ANOTHER_TAB_COPY = "This clip is being edited in another tab. Take over here, or save there first.";

/** What a tab that cannot take over (a degraded owner has no Take over control) is told instead. */
export const NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY =
  "Another tab has unsaved changes to this clip. Save there first, then try again.";
export const NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY =
  "This clip is being edited in another tab. Save there first, then try again.";

type AnotherTabReason = "unsaved-in-another-tab" | "editing-in-another-tab";

/** The copy for a barrier another tab blocked. The caller knows whether this tab has a Take over control. */
export function anotherTabCopy(reason: AnotherTabReason, canTakeOver: boolean): string {
  if (reason === "unsaved-in-another-tab") {
    return canTakeOver ? UNSAVED_IN_ANOTHER_TAB_COPY : NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY;
  }
  return canTakeOver ? EDITING_IN_ANOTHER_TAB_COPY : NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY;
}

function blockedByAnotherTab(result: StudioOperationResult | null): AnotherTabReason | null {
  if (result?.kind !== "cloud-blocked") return null;
  return result.reason === "unsaved-in-another-tab" || result.reason === "editing-in-another-tab"
    ? result.reason
    : null;
}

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
  canTakeOver = true,
): Promise<CloudCheckpoint> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<StudioOperationResult | null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const result = await Promise.race([checkpoint(), timedOut]);
    if (result?.kind === "cloud-current") return { ok: true };
    const blocked = blockedByAnotherTab(result);
    if (blocked) return { ok: false, message: anotherTabCopy(blocked, canTakeOver) };
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Why Save did not finish. The Device Draft is only called safe while this browser can hold one. */
export function saveFailureCopy(
  result: StudioOperationResult,
  deviceDraftDegraded: boolean,
  canTakeOver = true,
): string {
  const blocked = blockedByAnotherTab(result);
  if (blocked) return anotherTabCopy(blocked, canTakeOver);
  const lead =
    result.kind === "cloud-blocked" && result.reason === "semantic-rejection"
      ? "Correct the rejected edit and save again."
      : "Narriflow could not make this revision current yet.";
  return `${lead} ${deviceDraftDegraded ? "Keep this tab open until it saves." : "Your device draft is safe."}`;
}

/**
 * The toast Save shows when it did not finish. Another tab blocking it is not a paused save (this tab's own
 * save may well have landed), so it gets its own title.
 */
export function saveToastFor(
  result: StudioOperationResult,
  deviceDraftDegraded: boolean,
  canTakeOver: boolean,
): { title: string; description: string } {
  return {
    title: blockedByAnotherTab(result) ? "Changes in another tab" : "Save paused",
    description: saveFailureCopy(result, deviceDraftDegraded, canTakeOver),
  };
}
