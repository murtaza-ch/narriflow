import { isApiError } from "@narriflow/api-client/core";

/** The API accepts or mints only these (`apps/api/src/http/logging.ts`, Hono's request ID rule). */
const REQUEST_ID = /^[\w=-]{1,64}$/;

interface Exception { type?: unknown; value?: unknown }

/** PostHog builds `$exception` from an error's name, message and stack, so the `requestId` an
 * `ApiError` keeps would be lost. A capture-phase listener reads it off the error before PostHog's
 * own handler runs, and `before_send` adds it to the event for the same error. The id finds the
 * API's `http_request` log line. Only a real `ApiError` with a well-formed id counts, and neither
 * side may throw: a listener that threw would raise a second error. */
export function createExceptionRequestIds() {
  let pending: { type: string; value: string; requestId: string } | undefined;
  return {
    observe(error: unknown) {
      pending = undefined;
      try {
        if (!isApiError(error)) return;
        const { name, message, requestId } = error;
        if (typeof requestId === "string" && REQUEST_ID.test(requestId) && typeof message === "string") {
          pending = { type: String(name), value: message, requestId };
        }
      } catch {
        pending = undefined;
      }
    },
    attach<Event extends { event: string; properties: Record<string, unknown> }>(event: Event): Event {
      try {
        if (event.event !== "$exception" || !pending) return event;
        const list = event.properties.$exception_list;
        const first = (Array.isArray(list) ? list[0] : undefined) as Exception | undefined;
        if (first?.type !== pending.type || first.value !== pending.value) return event;
        const { requestId } = pending;
        pending = undefined;
        return { ...event, properties: { ...event.properties, requestId } };
      } catch {
        return event;
      }
    },
  };
}
