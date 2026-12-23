import { expect, spyOn, test } from "bun:test";
import type { ApiWorkerBindings } from "../worker-bindings";
import { alertUploadFailure } from "./upload-alert";

const webhook = "https://discord.test/api/webhooks/1/PRIVATE_TOKEN";

/** The messages one finished request posts. */
async function posted(path: string, status: number, options: { method?: string; bindings?: Partial<Record<string, string>> } = {}): Promise<string[]> {
  const messages: string[] = [], work: Promise<unknown>[] = [];
  const request = spyOn(globalThis, "fetch").mockImplementation((async (_url: unknown, init?: RequestInit) => {
    messages.push(JSON.parse(String(init?.body)).content);
    return Response.json({ id: "1" });
  }) as unknown as typeof fetch);
  try {
    alertUploadFailure({ request: new Request(`https://api.test${path}`, { method: options.method ?? "POST" }), status, requestId: "req-1",
      bindings: { ALERT_WEBHOOK_URL: webhook, ...options.bindings } as unknown as ApiWorkerBindings, waitUntil: promise => { work.push(promise); } });
    await Promise.all(work);
    return messages;
  } finally { request.mockRestore(); }
}

test("a server error on any upload request posts one message that names the step, the status and the request", async () => {
  expect(await posted("/api/upload-sessions/open", 503)).toEqual([
    '🟠 Warning `upload_request_failed`: a video upload\'s "open" request answered 503. The upload may have been retried and finished. Request req-1']);
  for (const [path, method, step] of [["/api/upload-sessions/finalize", "POST", "finalize"], ["/api/v1/uploads", "POST", "open"], ["/api/v1/uploads/secret-id", "GET", "status"],
    ["/api/v1/uploads/secret-id", "DELETE", "discard"], ["/api/v1/uploads/secret-id/grants", "POST", "grants"],
    ["/mcp/integrations/secret-id/upload-sessions/open", "POST", "open"]] as const) {
    const [message, ...more] = await posted(path, 500, { method });
    expect(more).toEqual([]);
    expect(message).toContain(`"${step}" request answered 500`);
    expect(message).not.toContain("secret-id");
  }
});

test("nothing is posted for a refusal, another route, a planned drain or without a webhook", async () => {
  expect(await posted("/api/upload-sessions/open", 402)).toEqual([]);
  expect(await posted("/api/projects", 500)).toEqual([]);
  for (const ADMISSION_STATE of ["closed", "fenced"]) expect(await posted("/api/upload-sessions/open", 503, { bindings: { ADMISSION_STATE } })).toEqual([]);
  expect(await posted("/api/upload-sessions/open", 503, { bindings: { ALERT_WEBHOOK_URL: undefined } })).toEqual([]);
});
