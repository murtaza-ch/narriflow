import { expect, spyOn, test } from "bun:test";
import { CLIP_DETECTION_JSON_SCHEMA } from "./clip-selection-policy";
import { createClipSelectionProvider, PROVIDER_RESPONSE_MAX_BYTES, type ClipSelectionProviderRequest } from "./clip-selection-provider";
import { WorkflowFailure } from "./workflow-attempt-contract";

const now = new Date("2026-10-31T00:00:00Z"), deadline = new Date("2026-10-31T00:10:00Z");
const config = { apiKey: "test-secret", model: "gpt-6-luna", reasoningEffort: "medium", now: () => now };
const request = (overrides: Partial<ClipSelectionProviderRequest> = {}): ClipSelectionProviderRequest => ({ systemPrompt: "s", userPrompt: "u", schemaName: "clip_detection",
  schema: CLIP_DETECTION_JSON_SCHEMA, maxOutputTokens: 32_000, operationDeadlineAt: deadline, signal: new AbortController().signal, ...overrides });
const answer = (usage?: Record<string, number>) => ({ status: "completed", output: [{ content: [{ type: "output_text", text: '{"clips":[]}' }] }], usage });
const transportRetry = { kind: "retry", code: "openai_request_failed", dueAt: new Date("2026-10-31T00:00:30Z") } as const;

test("a user prompt sent once is kept out of the provider cache", async () => {
  let body: Record<string, unknown> = {};
  const provider = createClipSelectionProvider({ ...config, fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return Response.json(answer()); } });
  await provider.generate(request({ systemPrompt: "system", userPrompt: "user", userPromptSentOnce: true }));
  expect(body).toMatchObject({ prompt_cache_options: { mode: "explicit" },
    input: [{ role: "system", content: [{ type: "input_text", text: "system", prompt_cache_breakpoint: { mode: "explicit" } }] }, { role: "user", content: "user" }] });
  await provider.generate(request({ systemPrompt: "system", userPrompt: "user", userPromptSentOnce: false }));
  expect(body).not.toHaveProperty("prompt_cache_options");
  expect(body.input).toEqual([{ role: "system", content: "system" }, { role: "user", content: "user" }]);
});

test("a call names a service tier only when it is asked for one", async () => {
  let body: Record<string, unknown> = {};
  const provider = createClipSelectionProvider({ ...config, fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return Response.json(answer()); } });
  await provider.generate(request({ serviceTier: "priority" }));
  expect(body.service_tier).toBe("priority");
  await provider.generate(request());
  expect(body).not.toHaveProperty("service_tier");
});

test("selection retains the Responses structured-output contract in one bounded request", async () => {
  let requests = 0;
  const provider = createClipSelectionProvider({ ...config, fetch: async (url, init) => {
    requests++;
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test-secret");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: "gpt-6-luna", input: [{ role: "system", content: "system" }, { role: "user", content: "user" }],
      reasoning: { effort: "medium" }, text: { format: { type: "json_schema", name: "clip_detection", strict: true,
        schema: { type: "object", additionalProperties: false, required: ["clips"] } } }, max_output_tokens: 32_000 });
    expect(body.text.format.schema.properties.clips.items.required).toContain("broll_cues");
    expect(body.text.format.schema.properties.clips.items.required).toContain("emphasis_words");
    expect(body.text.format.schema.properties.clips.items.properties.emphasis_words).toEqual({ type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 40 } });
    return Response.json({ status: "completed", output: [{ content: [{ type: "output_text", text: '{"clips":[]}' }] }], usage: { total_tokens: 135 } },
      { headers: { "x-request-id": "request-1", "x-ratelimit-remaining-requests": "4" } });
  } });
  expect(await provider.generate(request({ systemPrompt: "system", userPrompt: "user" }))).toMatchObject({ kind: "completed", content: '{"clips":[]}', tokensUsed: 135,
    providerRequestId: "request-1", rateLimitHeaders: { "x-ratelimit-remaining-requests": "4" } });
  expect(requests).toBe(1);
});

test("429 returns explicit Retry-After without a second HTTP request and cannot park beyond the window deadline", async () => {
  for (const [retryAfter, expected] of [["91", "2026-10-31T00:01:31Z"], ["Sat, 31 Oct 2026 00:04:00 GMT", "2026-10-31T00:04:00Z"], ["9999", "2026-10-31T00:10:00Z"]]) {
    let requests = 0;
    const provider = createClipSelectionProvider({ ...config, fetch: async () => { requests++; return Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429, headers: { "retry-after": retryAfter! } }); } });
    expect(await provider.generate(request())).toMatchObject({ kind: "retry", dueAt: new Date(expected!), code: "openai_request_failed" });
    expect(requests).toBe(1);
  }
});

test("quota exhaustion stays permanent and truncated output retains its distinct failure", async () => {
  const quota = createClipSelectionProvider({ ...config, fetch: async () => Response.json({ error: { code: "credit_balance_exhausted" } }, { status: 429 }) });
  await expect(quota.generate(request())).rejects.toMatchObject({ code: "openai_quota_exhausted", disposition: "permanent" });
  const truncated = createClipSelectionProvider({ ...config, fetch: async () => Response.json({ status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }) });
  await expect(truncated.generate(request())).rejects.toMatchObject({ code: "clip_detection_truncated" });
});

test("an expired window sends no request, and transport ambiguity is left to the bounded domain retry", async () => {
  let requests = 0;
  const provider = createClipSelectionProvider({ ...config, fetch: async () => { requests++; throw new TypeError("socket closed"); } });
  await expect(provider.generate(request({ operationDeadlineAt: now }))).rejects.toMatchObject({ code: "operation_deadline_exceeded" });
  expect(requests).toBe(0);
  expect(await provider.generate(request())).toMatchObject(transportRetry);
  expect(requests).toBe(1);
});

test("the caller names the schema and output ceiling, and the token split comes back", async () => {
  const schema = { type: "object", additionalProperties: false, required: [], properties: {} };
  const bodies: unknown[] = [];
  let usage: Record<string, number> | undefined = { input_tokens: 900, output_tokens: 120, total_tokens: 1020 };
  const provider = createClipSelectionProvider({ ...config, fetch: async (_url, init) => { bodies.push(JSON.parse(String(init?.body))); return Response.json(answer(usage)); } });
  expect(await provider.generate(request({ schemaName: "clip_editor", schema, maxOutputTokens: 4_321 }))).toMatchObject({ kind: "completed", tokensUsed: 1020, inputTokens: 900, outputTokens: 120 });
  expect(bodies[0]).toMatchObject({ text: { format: { type: "json_schema", name: "clip_editor", strict: true, schema } }, max_output_tokens: 4_321 });
  usage = undefined;
  expect(await provider.generate(request())).toMatchObject({ kind: "completed", tokensUsed: 0, inputTokens: 0, outputTokens: 0 });
});

test("the caller's signal is the only abort, and an abort before the headers is a retry", async () => {
  const controller = new AbortController();
  let requests = 0;
  const signals: (AbortSignal | null | undefined)[] = [];
  const provider = createClipSelectionProvider({ ...config, fetch: (_url, init) => {
    requests++;
    signals.push(init?.signal);
    return new Promise<Response>((_resolve, reject) => { init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)); });
  } });
  const pending = provider.generate(request({ signal: controller.signal }));
  controller.abort();
  expect(await pending).toMatchObject(transportRetry);
  // Asserted here, not inside the mock, where a failed expect would be caught as a transport failure.
  expect(signals).toHaveLength(1);
  expect(signals[0]).toBe(controller.signal);
  expect(await provider.generate(request({ signal: controller.signal }))).toMatchObject(transportRetry);
  expect(requests).toBe(1);
});

test("an abort with a WorkflowFailure as its reason is still the transport retry", async () => {
  const controller = new AbortController();
  const provider = createClipSelectionProvider({ ...config, fetch: (_url, init) =>
    new Promise<Response>((_resolve, reject) => { init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)); }) });
  const pending = provider.generate(request({ signal: controller.signal }));
  controller.abort(new WorkflowFailure("caller_cancelled", "permanent", "The caller stopped"));
  expect(await pending).toMatchObject(transportRetry);
});

test("an abort as a bodyless response arrives is the transport retry, not a provider answer", async () => {
  const controller = new AbortController();
  const provider = createClipSelectionProvider({ ...config, fetch: async () => {
    controller.abort();
    return new Response(null, { status: 204 });
  } });
  expect(await provider.generate(request({ signal: controller.signal }))).toMatchObject(transportRetry);
});

test("an abort or a lost connection during the body read is the same retry", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const stalled = createClipSelectionProvider({ ...config, fetch: async () => new Response(new ReadableStream<Uint8Array>({
    start(stream) { stream.enqueue(new TextEncoder().encode(JSON.stringify(answer()))); },
    pull() { setTimeout(() => controller.abort(), 0); return new Promise<void>(() => {}); },
    cancel() { cancelled = true; },
  }), { headers: { "x-request-id": "request-2" } }) });
  // The bytes already read are a whole valid answer, and still not one.
  expect(await stalled.generate(request({ signal: controller.signal }))).toMatchObject({ ...transportRetry, providerRequestId: "request-2" });
  expect(cancelled).toBe(true);
  for (const status of [200, 500]) {
    const dropped = createClipSelectionProvider({ ...config, fetch: async () => new Response(new ReadableStream({ pull(stream) { stream.error(new TypeError("connection reset")); } }), { status }) });
    expect(await dropped.generate(request())).toMatchObject(transportRetry);
  }
});

test("a Retry-After is capped by the window deadline and not by how long the call may run", async () => {
  const provider = createClipSelectionProvider({ ...config, fetch: async () => Response.json({}, { status: 429, headers: { "retry-after": "60" } }) });
  expect(await provider.generate(request({ operationDeadlineAt: new Date("2026-10-31T00:05:00Z"), signal: AbortSignal.timeout(20_000) }))).toMatchObject({ dueAt: new Date("2026-10-31T00:01:00Z") });
});

/** 64 KiB chunks with no Content-Length: the bytes of `body` padded with spaces to `byteLength`, then more that nobody should pull. */
function chunkedBody(body: string, byteLength: number, extraChunks: number, onCancel?: () => void) {
  const bytes = new Uint8Array(byteLength).fill(32);
  bytes.set(new TextEncoder().encode(body));
  const seen = { pulls: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const offset = seen.pulls++ * 65_536;
      if (offset < bytes.length) controller.enqueue(bytes.slice(offset, offset + 65_536));
      else if (extraChunks-- > 0) controller.enqueue(new Uint8Array(65_536).fill(32));
      else controller.close();
    },
    cancel() { seen.cancelled = true; onCancel?.(); },
  }, { highWaterMark: 0 });
  return { stream, seen };
}

test("a body of exactly the bound parses", async () => {
  const { stream, seen } = chunkedBody(JSON.stringify(answer()), PROVIDER_RESPONSE_MAX_BYTES, 0);
  const provider = createClipSelectionProvider({ ...config, fetch: async () => new Response(stream) });
  expect(await provider.generate(request())).toMatchObject({ kind: "completed", content: '{"clips":[]}' });
  expect(seen.cancelled).toBe(false);
});

test("a body past the bound fails permanently at the crossing chunk and is never parsed", async () => {
  for (const status of [200, 503]) {
    const { stream, seen } = chunkedBody(JSON.stringify(answer()), PROVIDER_RESPONSE_MAX_BYTES + 1, 4);
    const provider = createClipSelectionProvider({ ...config, fetch: async () => new Response(stream, { status }) });
    const parse = spyOn(JSON, "parse");
    try {
      await expect(provider.generate(request())).rejects.toMatchObject({ code: "openai_response_too_large", disposition: "permanent" });
      expect(parse).not.toHaveBeenCalled();
    } finally { parse.mockRestore(); }
    // 32 chunks fill the bound; the 33rd crosses it and nothing after it is pulled.
    expect(seen).toEqual({ pulls: 33, cancelled: true });
  }
});

test("an abort raised by cancelling an oversize body leaves the failure permanent", async () => {
  const controller = new AbortController();
  const { stream, seen } = chunkedBody(JSON.stringify(answer()), PROVIDER_RESPONSE_MAX_BYTES + 1, 4, () => controller.abort());
  const provider = createClipSelectionProvider({ ...config, fetch: async () => new Response(stream) });
  const parse = spyOn(JSON, "parse");
  try {
    await expect(provider.generate(request({ signal: controller.signal }))).rejects.toMatchObject({ code: "openai_response_too_large", disposition: "permanent" });
    expect(parse).not.toHaveBeenCalled();
  } finally { parse.mockRestore(); }
  expect(controller.signal.aborted).toBe(true);
  expect(seen).toEqual({ pulls: 33, cancelled: true });
});
