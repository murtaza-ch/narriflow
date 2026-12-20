interface Exception { type?: unknown; value?: unknown }

/** PostHog builds `$exception` from an error's name, message and stack, so the `requestId` an
 * `ApiError` keeps would be lost. A capture-phase listener reads it off the error before PostHog's
 * own handler runs, and `before_send` adds it to the event for the same error. The id finds the
 * API's `http_request` log line. */
export function createExceptionRequestIds() {
  let pending: { type: string; value: string; requestId: string } | undefined;
  return {
    observe(error: unknown) {
      const candidate = error as { name?: unknown; message?: unknown; requestId?: unknown } | null | undefined;
      pending = candidate && typeof candidate.requestId === "string" && typeof candidate.message === "string"
        ? { type: String(candidate.name), value: candidate.message, requestId: candidate.requestId }
        : undefined;
    },
    attach<Event extends { event: string; properties: Record<string, unknown> }>(event: Event): Event {
      if (event.event !== "$exception" || !pending) return event;
      const list = event.properties.$exception_list;
      const first = (Array.isArray(list) ? list[0] : undefined) as Exception | undefined;
      if (first?.type !== pending.type || first.value !== pending.value) return event;
      const { requestId } = pending;
      pending = undefined;
      return { ...event, properties: { ...event.properties, requestId } };
    },
  };
}
