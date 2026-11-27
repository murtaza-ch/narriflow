import type { GenerationDraftInput } from "@narriflow/validators";
import type { GenerationDraftSaveResult } from "@narriflow/validators/api/ingest";

export type DraftSaveRequest = (draft: GenerationDraftInput, expectedVersion: number) => Promise<GenerationDraftSaveResult>;

/**
 * Configure's draft saves, sent one at a time with the draft version this tab
 * last saw. A save asked for while one is in flight waits, and only the
 * latest waiting one is sent: every caller waiting on an older one gets the
 * latest one's result.
 *
 * A `stale` answer means a newer draft is on the server that this tab has not
 * seen (another tab, or a save whose answer was lost). Nothing is sent over
 * it: the save and everything waiting behind it answer `stale`, and every
 * later save does too until the tab adopts the server's draft (`adopt`).
 */
export function createDraftSaveQueue(request: DraftSaveRequest, version: number) {
  let known = version;
  type Waiter = { resolve: (result: GenerationDraftSaveResult) => void; reject: (error: unknown) => void };
  let waiting: { draft: GenerationDraftInput; settle: Waiter[] } | null = null;
  let sending = false;
  let idleWaiters: Array<() => void> = [];

  async function drain() {
    sending = true;
    while (waiting) {
      const job = waiting;
      waiting = null;
      try {
        const result = await request(job.draft, known);
        if (result.saved) known = result.version;
        const answered = [...job.settle];
        if (!result.saved && result.reason === "stale" && waiting) {
          // Saves asked for meanwhile were made over the same unseen draft.
          answered.push(...(waiting as { settle: Waiter[] }).settle);
          waiting = null;
        }
        for (const waiter of answered) waiter.resolve(result);
      } catch (error) {
        for (const waiter of job.settle) waiter.reject(error);
      }
    }
    sending = false;
    const done = idleWaiters;
    idleWaiters = [];
    for (const resolve of done) resolve();
  }

  return {
    /** Saves `draft`, or a later one asked for before it was sent. */
    save(draft: GenerationDraftInput): Promise<GenerationDraftSaveResult> {
      return new Promise((resolve, reject) => {
        waiting = { draft, settle: [...(waiting?.settle ?? []), { resolve, reject }] };
        if (!sending) void drain();
      });
    },
    /** The tab now shows the server's draft at `version`; later saves are made against it. */
    adopt(version: number) {
      known = version;
    },
    /** The version the next save is made against. */
    version: () => known,
    /** Answers once every save asked for so far has landed or failed, so Finalize is made from this tab's own latest draft. */
    idle(): Promise<void> {
      if (!sending && !waiting) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.push(resolve));
    },
  };
}

export type DraftSaveQueue = ReturnType<typeof createDraftSaveQueue>;
