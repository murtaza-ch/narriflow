import { CLOSE_CHECKPOINT_TIMEOUT_MS, type StudioEditingSession, type StudioSessionSnapshot } from "./studio-editing-session";

/**
 * Edits that neither the cloud nor a Device Draft holds exist only in this tab's memory, and an in-app
 * navigation (unlike closing the tab) shows no browser warning, so leaving would lose them unasked.
 */
export function leaveNeedsConfirmation(snapshot: Pick<StudioSessionSnapshot, "cloud" | "durability">): boolean {
  return snapshot.cloud.dirty && snapshot.durability.device === "degraded";
}

/**
 * Leaving the Studio inside the app waits for the cloud to hold the latest
 * edits, so the next page never opens on a stale clip. A blocked or slow save
 * must not trap the user: after the timeout (or any non-current result) they
 * leave anyway and the Device Draft carries the edits. Offline there is nothing
 * to wait for, so they leave at once.
 *
 * The one exception is a session whose edits no Device Draft holds (browser storage unavailable) and
 * which the cloud still lacks: the answer is `"confirm"`, and the caller asks before navigating.
 */
export async function checkpointBeforeLeaving(
  session: Pick<StudioEditingSession, "perform" | "getSnapshot">,
  timeoutMs: number = CLOSE_CHECKPOINT_TIMEOUT_MS,
  isOnline: () => boolean = () => navigator.onLine !== false,
): Promise<"leave" | "confirm"> {
  if (isOnline()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([session.perform({ type: "checkpoint-cloud" }), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
  return leaveNeedsConfirmation(session.getSnapshot()) ? "confirm" : "leave";
}
