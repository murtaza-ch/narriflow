import { isApiError } from "@narriflow/api-client/core";

/** The API mints a UUID per request (`apps/api/src/http/logging.ts`); anything else is not its ID. */
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface Exception { type?: unknown; value?: unknown }

/** PostHog builds `$exception` from an error's name, message and stack, so the `requestId` an
 * `ApiError` keeps would be lost. A capture-phase listener reads it off the error before PostHog's
 * own handler runs, and `before_send` adds it to the event for the same error. The id finds the
 * API's `http_request` log line. Only a real `ApiError` with a well-formed id counts, and neither
 * side may throw: a listener that threw would raise a second error.
 *
 * The id lives only for the event dispatch that observed it. PostHog captures synchronously inside
 * that dispatch, but its event carries no reference to the error object, so it cannot be keyed on
 * the error; instead it is dropped at the next task. If PostHog skips a capture (rate limit,
 * suppression rule), a later exception with the same name and message cannot inherit the id.
 *
 * One known limit: an exception raised and skipped inside another one's dispatch (re-entrant, same
 * name and message) can lend its id to the outer capture. The id is a debugging hint, never proof;
 * confirm it against the `http_request` line's route and time. */
export function createExceptionRequestIds(options: { afterDispatch?: (clear: () => void) => void } = {}) {
  const afterDispatch = options.afterDispatch ?? ((clear: () => void) => { setTimeout(clear, 0); });
  let pending: { type: string; value: string; requestId: string } | undefined;
  return {
    observe(error: unknown) {
      pending = undefined;
      try {
        if (!isApiError(error)) return;
        const { name, message, requestId } = error;
        if (typeof requestId === "string" && REQUEST_ID.test(requestId) && typeof message === "string") {
          const observed = { type: String(name), value: message, requestId };
          pending = observed;
          afterDispatch(() => { if (pending === observed) pending = undefined; });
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
