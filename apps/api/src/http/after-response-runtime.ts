import type { AfterResponse } from "./after-response";

let workerWaitUntil: ((work: Promise<unknown>) => void) | null = null;
// Resolved once when the Worker loads; outside workerd there is none.
void import("cloudflare:workers").then(
  (workers) => { workerWaitUntil = workers.waitUntil; },
  () => undefined,
);

/**
 * The Worker's `waitUntil`. The work starts inside the request, so it keeps the
 * request's services (the progress port). Where there is no execution context
 * the work is dropped rather than awaited: it is only ever a hint.
 */
export const afterResponse: AfterResponse = (work) => {
  if (workerWaitUntil) workerWaitUntil(work().catch(() => undefined));
};
