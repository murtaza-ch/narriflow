import { expect, test } from "bun:test";
import { createExceptionRequestIds } from "./exception-request-id";

const exception = (type: string, value: string) => ({ event: "$exception", properties: { $exception_list: [{ type, value }] } });

test("an API error's requestId joins the $exception PostHog builds for it, once", () => {
  const ids = createExceptionRequestIds();
  const error = Object.assign(new Error("Project not found."), { name: "ApiError", requestId: "req-1" });
  ids.observe(error);
  expect(ids.attach(exception("ApiError", "Project not found.")).properties).toMatchObject({ requestId: "req-1" });
  expect(ids.attach(exception("ApiError", "Project not found.")).properties).not.toHaveProperty("requestId");
});

test("other events, other errors and errors without a requestId are left alone", () => {
  const ids = createExceptionRequestIds();
  ids.observe(Object.assign(new Error("boom"), { name: "ApiError", requestId: "req-2" }));
  const pageview = { event: "$pageview", properties: {} };
  expect(ids.attach(pageview)).toBe(pageview);
  expect(ids.attach(exception("TypeError", "x is undefined")).properties).not.toHaveProperty("requestId");
  ids.observe(new Error("plain"));
  expect(ids.attach(exception("Error", "plain")).properties).not.toHaveProperty("requestId");
  ids.observe(undefined);
  expect(ids.attach(exception("ApiError", "boom")).properties).not.toHaveProperty("requestId");
});
