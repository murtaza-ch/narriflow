import type { GenerationDraftInput } from "@narriflow/validators";
import type { GenerationDraftSaveResult } from "@narriflow/validators/api/ingest";

export type DraftSaveRequest = (draft: GenerationDraftInput, expectedVersion: number) => Promise<GenerationDraftSaveResult>;

/** How many times one save follows a newer version before giving up: another tab keeps saving. */
const STALE_RETRIES = 2;

/**
 * Configure's draft saves, sent one at a time with the draft version the last
 * accepted save returned. A save asked for while one is in flight waits, and
 * only the latest waiting one is sent: every caller waiting on an older one
 * gets the latest one's result. A `stale` answer means a save this tab no
 * longer waits on landed first (a lost response, another tab); the latest
 * settings are sent again on that version. The server refuses every older
 * write, so the draft always ends with the latest choice.
 */
export function createDraftSaveQueue(request: DraftSaveRequest, version: number) {
  let known = version;
  let waiting: { draft: GenerationDraftInput; settle: Array<{ resolve: (result: GenerationDraftSaveResult) => void; reject: (error: unknown) => void }> } | null = null;
  let sending = false;

  async function send(draft: GenerationDraftInput): Promise<GenerationDraftSaveResult> {
    for (let attempt = 0; ; attempt++) {
      const result = await request(draft, known);
      if (result.saved || result.reason === "stale") known = result.version;
      // A newer save waiting will carry the latest settings on this version.
      if (result.saved || result.reason !== "stale" || attempt >= STALE_RETRIES || waiting) return result;
    }
  }

  async function drain() {
    sending = true;
    while (waiting) {
      const job = waiting;
      waiting = null;
      try {
        const result = await send(job.draft);
        for (const waiter of job.settle) waiter.resolve(result);
      } catch (error) {
        for (const waiter of job.settle) waiter.reject(error);
      }
    }
    sending = false;
  }

  return {
    /** Saves `draft`, or a later one asked for before it was sent. */
    save(draft: GenerationDraftInput): Promise<GenerationDraftSaveResult> {
      return new Promise((resolve, reject) => {
        waiting = { draft, settle: [...(waiting?.settle ?? []), { resolve, reject }] };
        if (!sending) void drain();
      });
    },
    /** The version the next save is made against. */
    version: () => known,
  };
}

export type DraftSaveQueue = ReturnType<typeof createDraftSaveQueue>;
