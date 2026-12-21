import type { StreamStatus } from "./socket";

/** The shortest wait of the stream-down fallback; each read adds up to half again, at random. */
export const PROGRESS_FALLBACK_POLL_MS = 30_000;

/**
 * Whether a live channel is known to be down: a connection failed and has not
 * opened since. Merely connecting (the first open, a routine reconnect) is not
 * down, and neither is a stream that ended for good (its consumer handles that).
 */
export function nextStreamDown(previous: boolean, status: StreamStatus): boolean {
  if (status.state === "reconnecting") return true;
  if (status.state === "open" || status.state === "closed") return false;
  return previous;
}

/** One fallback wait: 30 to 45 s, so tabs that lost the same channel do not read in step. */
export function progressFallbackDelayMs(random: () => number = Math.random): number {
  return PROGRESS_FALLBACK_POLL_MS + Math.round(random() * (PROGRESS_FALLBACK_POLL_MS / 2));
}

/**
 * The one stream-down fallback, as query options. Live state reaches the
 * browser through the progress channels; while the channel that would refresh
 * a read is known to be down and the read still shows an active job, the read
 * repeats every 30 to 45 s (only while the tab is visible). Anything else
 * waits for the channel: its reopen re-reads what it may have missed.
 * `delayMs` exists for tests that scale the wait down.
 */
export function streamDownFallback<TData>(
  down: boolean,
  active: (data: TData | undefined) => boolean = () => true,
  delayMs: () => number = progressFallbackDelayMs,
) {
  return {
    // The stream-down fallback (ADR 0019): the only polling of live state.
    refetchInterval: (query: { state: { data: TData | undefined } }) => (down && active(query.state.data) ? delayMs() : false),
    refetchIntervalInBackground: false,
  } as const;
}
