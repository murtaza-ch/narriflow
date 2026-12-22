import type { StreamStatus } from "./socket";

/** In flight on a healthy socket: the shortest wait; each read adds up to half again, at random (60 to 90 s). */
export const LIVE_READ_MS = 60_000;
/** In flight while the socket that would refresh the read is known down (30 to 45 s). */
export const DOWN_READ_MS = 30_000;
/** After the caller's own action starts a job it watches: reads this long after the action, then the cadence. */
export const FOLLOW_UP_READS_MS = [2_000, 5_000, 10_000, 20_000] as const;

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

/** One live-read period: 60 to 90 s, or 30 to 45 s while the socket is down, so tabs never read in step. */
export function liveReadDelayMs(down: boolean, random: () => number = Math.random): number {
  const base = down ? DOWN_READ_MS : LIVE_READ_MS;
  return base + Math.round(random() * (base / 2));
}

/** The facts a live read takes from its query: what it shows and when its last read landed or failed. */
export interface LiveReadQuery<TData> {
  state: { data: TData | undefined; dataUpdatedAt: number; errorUpdatedAt: number };
}

/** The most a due read waits; a tab's jitter hides it. */
const DUE_READ_MS = 1_000;

/**
 * The time left to the next multiple of `period` after `at`. A re-render asks
 * again, and TanStack Query restarts its timer whenever the answer changes, so
 * the answer names one deadline however often it is asked. Around a deadline,
 * just before and just after it, the answer is one constant, which restarts
 * nothing: a re-render there cannot push the read to the next period.
 */
function untilNextRead(at: number, period: number, now: number): number {
  const due = Math.min(DUE_READ_MS, period / 30);
  const elapsed = Math.max(0, now - at);
  const past = elapsed % period;
  return period - past <= due || (elapsed >= period && past < due) ? due : period - past;
}

export interface LiveReadOptions<TData> {
  /** Whether what the read shows is still moving without the viewer (a render, a post going out). */
  inFlight: (data: TData | undefined) => boolean;
  /** The channel that would refresh this read is known down (`nextStreamDown`). */
  down?: boolean;
  /** When the viewer's own action started the job: follow-up reads at `FOLLOW_UP_READS_MS` after it. */
  since?: number | null;
  /** Scales the period in tests. */
  delayMs?: (down: boolean) => number;
  now?: () => number;
}

/**
 * The one timed refresh of live state, as query options (ADR 0019). Notices
 * and progress events make a change show at once; this bounds how long one
 * that was never announced (a lost notice, a producer that sends none) can
 * stay hidden. It reads only while what the read shows is in flight and the
 * tab is visible: every 60 to 90 s, every 30 to 45 s while the socket is known
 * down, never otherwise. A read with nothing in flight costs nothing.
 *
 * The period counts from the query's last read and its jitter comes from that
 * time, so a re-render keeps the deadline. A read whose job starts or whose
 * socket drops long after its last read joins mid-period, at a phase of its
 * own: tabs that lose their sockets together do not read together.
 */
export function liveRead<TData>(options: LiveReadOptions<TData>) {
  return {
    refetchInterval: (query: LiveReadQuery<TData>): number | false => {
      if (!options.inFlight(query.state.data)) return false;
      const now = options.now?.() ?? Date.now();
      if (options.since !== undefined && options.since !== null) {
        const elapsed = now - options.since;
        // The next follow-up still ahead; a read just made for one moves on to the next.
        const next = FOLLOW_UP_READS_MS.find((offset) => offset > elapsed + 250);
        if (next !== undefined) return next - elapsed;
      }
      const down = options.down ?? false;
      const at = Math.max(query.state.dataUpdatedAt, query.state.errorUpdatedAt);
      // Golden-ratio multiples of `at`: spread evenly over [0, 1) even for reads a millisecond apart.
      return untilNextRead(at, options.delayMs?.(down) ?? liveReadDelayMs(down, () => (at * 0.6180339887498949) % 1), now);
    },
    refetchIntervalInBackground: false,
  } as const;
}
