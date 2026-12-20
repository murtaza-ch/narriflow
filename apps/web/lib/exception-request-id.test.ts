import { expect, test } from "bun:test";
import { ApiError } from "@narriflow/api-client/core";
import { scrubAnalyticsEvent } from "./analytics";
import { createExceptionRequestIds } from "./exception-request-id";

const exception = (type: string, value: string) => ({ event: "$exception", properties: { $exception_list: [{ type, value }] } as Record<string, unknown> });

test("a real ApiError's requestId joins the $exception PostHog builds for it, once", () => {
  const ids = createExceptionRequestIds();
  const requestId = crypto.randomUUID();
  ids.observe(new ApiError({ code: "project_not_found", message: "Project not found.", status: 404, requestId }));
  expect(ids.attach(exception("ApiError", "Project not found.")).properties).toMatchObject({ requestId });
  expect(ids.attach(exception("ApiError", "Project not found.")).properties).not.toHaveProperty("requestId");
});

test("an unrelated error carrying private data in requestId never reaches PostHog", () => {
  const ids = createExceptionRequestIds();
  const error = Object.assign(new Error("boom"), { name: "ApiError", requestId: "sam@example.com" });
  ids.observe(error);
  const event = scrubAnalyticsEvent(ids.attach(exception("ApiError", "boom")));
  expect(event.properties).not.toHaveProperty("requestId");
  expect(JSON.stringify(event)).not.toContain("sam@example.com");
});

test("an ApiError whose requestId is not the API's format is ignored", () => {
  const ids = createExceptionRequestIds();
  ids.observe(new ApiError({ code: "x", message: "bad", status: 500, requestId: "sam@example.com" }));
  expect(ids.attach(exception("ApiError", "bad")).properties).not.toHaveProperty("requestId");
});

test("a throwing getter cannot make the listener throw, and clears what an earlier error left", () => {
  const ids = createExceptionRequestIds();
  ids.observe(new ApiError({ code: "x", message: "first", status: 500, requestId: "req-1" }));
  const hostile = new ApiError({ code: "x", message: "second", status: 500, requestId: "req-2" });
  Object.defineProperty(hostile, "requestId", { get() { throw new Error("getter"); } });
  expect(() => ids.observe(hostile)).not.toThrow();
  expect(ids.attach(exception("ApiError", "first")).properties).not.toHaveProperty("requestId");
  const proxy = new Proxy({}, { getPrototypeOf() { throw new Error("trap"); } });
  expect(() => ids.observe(proxy)).not.toThrow();
});

test("other events and other errors are left alone", () => {
  const ids = createExceptionRequestIds();
  ids.observe(new ApiError({ code: "x", message: "boom", status: 500, requestId: "req-3" }));
  const pageview = { event: "$pageview", properties: {} };
  expect(ids.attach(pageview)).toBe(pageview);
  expect(ids.attach(exception("TypeError", "x is undefined")).properties).not.toHaveProperty("requestId");
  ids.observe(undefined);
  expect(ids.attach(exception("ApiError", "boom")).properties).not.toHaveProperty("requestId");
});
