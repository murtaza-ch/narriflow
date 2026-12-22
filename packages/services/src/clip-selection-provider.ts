import { openAiResponseText } from "./openai-responses";
import { parseRetryAfterMs } from "./retry-after";
import { WorkflowFailure, workflowHttpFailureDisposition } from "./workflow-attempt-contract";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type ErrorPayload = { error?: { code?: string | null; type?: string | null } };
const QUOTA_ERRORS = new Set(["credit_balance_exhausted", "insufficient_quota"]);
const OBSERVED_HEADERS = ["x-ratelimit-limit-requests", "x-ratelimit-limit-tokens", "x-ratelimit-remaining-requests", "x-ratelimit-remaining-tokens",
  "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens"] as const;
/** Far above a real answer. A longer body is a provider defect, so nothing is parsed and no retry is bought. */
export const PROVIDER_RESPONSE_MAX_BYTES = 2_097_152;

export function classifyOpenAiHttpFailure(status: number, payload: ErrorPayload | null): { code: string; disposition: "retryable" | "permanent" } {
  if (status === 429 && (QUOTA_ERRORS.has(payload?.error?.code ?? "") || QUOTA_ERRORS.has(payload?.error?.type ?? ""))) return { code: "openai_quota_exhausted", disposition: "permanent" };
  return { code: "openai_request_failed", disposition: workflowHttpFailureDisposition(status) };
}

export type ClipSelectionProviderRequest = {
  systemPrompt: string;
  userPrompt: string;
  /** No other request starts with this user prompt, so only the system prompt is worth caching.
   * Left out when one may: the passes over a window send the same prompt. */
  userPromptSentOnce?: boolean;
  schemaName: string;
  schema: Readonly<Record<string, unknown>>;
  maxOutputTokens: number;
  /** OpenAI's faster lane, at about twice the price. Left out, the project default applies. */
  serviceTier?: "priority";
  /** The window's own deadline. It caps a retry's due time and does not bound the call. */
  operationDeadlineAt: Date;
  /** The caller's one abort over the request and the body read. The provider adds no timer. */
  signal: AbortSignal;
};

export type ClipSelectionProviderResult =
  | { kind: "completed"; content: string; tokensUsed: number; inputTokens: number; outputTokens: number; providerRequestId: string | null; rateLimitHeaders: Readonly<Record<string, string>> }
  | { kind: "retry"; dueAt: Date; code: string; providerRequestId: string | null; rateLimitHeaders: Readonly<Record<string, string>> };

/** Counts the body as it arrives and decodes it only once all of it is inside the bound.
 *  An oversize body is a result, not a throw, so no transport catch can mistake it for a retry. */
async function readBoundedBody(response: Response, signal: AbortSignal): Promise<{ tooLarge: true } | { tooLarge: false; text: string }> {
  if (!response.body) {
    signal.throwIfAborted();
    return { tooLarge: false, text: "" };
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let byteLength = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > PROVIDER_RESPONSE_MAX_BYTES) {
        cancel();
        return { tooLarge: true };
      }
      chunks.push(new Uint8Array(value));
    }
    // A cancelled stream reads as a finished one. A partial body is not an answer.
    signal.throwIfAborted();
  } finally { signal.removeEventListener("abort", cancel); }
  return { tooLarge: false, text: await new Blob(chunks).text() };
}

/** Known-origin one-shot I/O. Workflows persist a due time instead of sleeping here. */
export function createClipSelectionProvider(config: { apiKey: string; model: string; reasoningEffort: string; fetch?: Fetch; now?: () => Date }) {
  if (!config.apiKey.trim()) throw new WorkflowFailure("openai_api_key_missing", "permanent", "OpenAI is not configured");
  if (!config.model.trim() || !config.reasoningEffort.trim()) throw new Error("clip_selection_configuration_invalid");
  const fetchImpl = config.fetch ?? fetch, clock = config.now ?? (() => new Date());
  return {
    async generate(input: ClipSelectionProviderRequest): Promise<ClipSelectionProviderResult> {
      const started = clock();
      if (!Number.isFinite(input.operationDeadlineAt.getTime()) || input.operationDeadlineAt <= started) throw new WorkflowFailure("operation_deadline_exceeded", "permanent", "Selection window deadline expired");
      if (!input.schemaName.trim() || !Number.isSafeInteger(input.maxOutputTokens) || input.maxOutputTokens <= 0) throw new Error("clip_selection_configuration_invalid");
      let providerRequestId: string | null = null;
      const rateLimitHeaders: Record<string, string> = {};
      const retry = (code: string, waitMs: number | null = null): ClipSelectionProviderResult => ({ kind: "retry",
        dueAt: new Date(Math.min(clock().getTime() + (waitMs ?? 30_000), input.operationDeadlineAt.getTime())), code, providerRequestId, rateLimitHeaders });
      let response: Response, read: Awaited<ReturnType<typeof readBoundedBody>>;
      try {
        input.signal.throwIfAborted();
        response = await fetchImpl("https://api.openai.com/v1/responses", { method: "POST", headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model: config.model, ...(input.serviceTier ? { service_tier: input.serviceTier } : {}),
            // The default cache mode also charges 1.25x input to store the user prompt.
            ...(input.userPromptSentOnce ? { prompt_cache_options: { mode: "explicit" } } : {}),
            input: [{ role: "system", content: input.userPromptSentOnce
              ? [{ type: "input_text", text: input.systemPrompt, prompt_cache_breakpoint: { mode: "explicit" } }] : input.systemPrompt },
              { role: "user", content: input.userPrompt }],
            reasoning: { effort: config.reasoningEffort }, text: { format: { type: "json_schema", name: input.schemaName, strict: true, schema: input.schema } }, max_output_tokens: input.maxOutputTokens }),
          signal: input.signal });
        providerRequestId = response.headers.get("x-request-id")?.slice(0, 160) ?? null;
        for (const name of OBSERVED_HEADERS) { const value = response.headers.get(name); if (value !== null) rateLimitHeaders[name] = value.slice(0, 100); }
        read = await readBoundedBody(response, input.signal);
        // An abort as the last byte or an empty body arrives is still an abort. An oversize body
        // is already decided: an abort its own cancellation triggers cannot buy a paid retry.
        if (!read.tooLarge) input.signal.throwIfAborted();
      } catch {
        // A lost connection or an abort, whatever its reason, is the same answer before and after the headers.
        return retry("openai_request_failed");
      }
      if (read.tooLarge) throw new WorkflowFailure("openai_response_too_large", "permanent", "OpenAI response exceeded the size limit");
      const body = read.text;
      let payload: (ErrorPayload & { status?: string; incomplete_details?: { reason?: string };
        usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number } }) | null;
      try { payload = JSON.parse(body); } catch { payload = null; }
      if (!response.ok || !payload) {
        const failure = classifyOpenAiHttpFailure(response.status, payload);
        if (failure.disposition === "permanent") throw new WorkflowFailure(failure.code, "permanent", "OpenAI rejected clip selection");
        return retry(failure.code, parseRetryAfterMs(response.headers.get("retry-after"), clock()));
      }
      if (payload.status === "incomplete") throw new WorkflowFailure("clip_detection_truncated", "retryable", "OpenAI response was incomplete");
      let content: string | null;
      try { content = openAiResponseText(payload); } catch { content = null; }
      if (!content) return retry("openai_request_failed");
      const usage = payload.usage;
      const count = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : 0;
      return { kind: "completed", content, tokensUsed: count(usage?.total_tokens ?? (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0)),
        inputTokens: count(usage?.input_tokens), outputTokens: count(usage?.output_tokens), providerRequestId, rateLimitHeaders };
    },
  };
}
