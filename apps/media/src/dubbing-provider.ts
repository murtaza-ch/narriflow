import { openAiResponseText } from "@narriflow/services/openai-responses";
import { parseDubTranslation } from "@narriflow/services/dubbing-policy";
import type { DubLine, FrozenDubbingRequest } from "@narriflow/validators/dubbing-execution";
import { guardedFetch, type GuardedFetchOptions } from "./outbound-transport";

export type DubProviderRequest = (url: string, options: GuardedFetchOptions) => Promise<Response>;
export type DubProviderFailure = { outcome: "unknown" } | { outcome: "rejected"; httpStatus: 400 | 401 | 403 | 404 | 413 | 415 | 422 | 429 };
const refusals = new Set([400, 401, 403, 404, 413, 415, 422, 429]);
type Options = { apiKey: string; signal: AbortSignal; request?: DubProviderRequest };
function unknown(phase: "request" | "response" | "body" | "payload", error?: unknown): DubProviderFailure {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" && new Set(["EEXIST", "EBADF", "ENOSPC", "EACCES", "EPERM", "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE"]).has(error.code) ? error.code : null;
  console.warn(JSON.stringify({ level: "warn", message: "dubbing_provider_outcome_unconfirmed", providerStage: "translation", phase, ioCode: code }));
  return { outcome: "unknown" };
}

async function post(body: object, options: Options): Promise<Response | DubProviderFailure> {
  if (!options.apiKey || options.apiKey.length > 8192 || /[\r\n\0]/.test(options.apiKey)) throw Error("dub_provider_configuration_invalid");
  options.signal.throwIfAborted();
  try {
    const response = await (options.request ?? guardedFetch)("https://api.openai.com/v1/responses", {
      method: "POST", headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]), timeoutMs: 120_000, maxRedirects: 0,
    });
    if (response.ok) return response;
    await response.body?.cancel().catch(() => {});
    return refusals.has(response.status) ? { outcome: "rejected", httpStatus: response.status as Extract<DubProviderFailure, { outcome: "rejected" }>["httpStatus"] } : unknown("response");
  } catch (error) {
    options.signal.throwIfAborted();return unknown("request", error);
  }
}

async function boundedJson(response: Response, maximum: number): Promise<unknown> {
  if (!response.body) throw Error("empty_body");
  const chunks: Uint8Array[] = [], reader = response.body.getReader();let size = 0;
  try { while (true) { const part = await reader.read();if (part.done) break;size += part.value.byteLength;if (size > maximum) throw Error("body_too_large");chunks.push(part.value); } }
  finally { await reader.cancel().catch(() => {}); }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
}

/** One fixed-origin POST, bounded response, and no automatic retry. */
export async function submitDubTranslation(body: object, expected: FrozenDubbingRequest["segments"], options: Options): Promise<DubProviderFailure | { outcome: "completed"; segments: DubLine[]; providerRequestId: string | null }> {
  const response = await post(body, options);if (!(response instanceof Response)) return response;
  try {
    const payload = await boundedJson(response, 1024 ** 2) as { id?: unknown } | null;
    const segments = parseDubTranslation(JSON.parse(openAiResponseText(payload) ?? ""), expected);
    if (!segments) return unknown("payload");
    const providerRequestId = typeof payload?.id === "string" && /^[A-Za-z0-9_.:-]{1,256}$/.test(payload.id) ? payload.id : null;
    return { outcome: "completed", segments, providerRequestId };
  } catch (error) { options.signal.throwIfAborted();return unknown("body", error); }
}

const LISTEN_TIMEOUT_MS = 20_000;
/** What an outside transcriber hears in one take. The line is its hint, so names and numbers come back spelled the same
 * way. Null when it cannot say: this only checks a take, so its own failure never fails a dub. */
export async function transcribeDubTake(take: Uint8Array<ArrayBuffer>, line: string, listener: { model: string; language: string }, options: Options): Promise<string | null> {
  const form = new FormData();
  form.set("model", listener.model);form.set("language", listener.language);form.set("prompt", line);
  form.set("file", new File([take], "take.wav", { type: "audio/wav" }));
  try {
    const body = await new Response(form).blob();
    const response = await (options.request ?? guardedFetch)("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": body.type }, body,
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(LISTEN_TIMEOUT_MS)]), timeoutMs: LISTEN_TIMEOUT_MS, maxRedirects: 0,
    });
    if (!response.ok) { await response.body?.cancel().catch(() => {});return null; }
    const { text } = await boundedJson(response, 256 * 1024) as { text?: unknown };
    return typeof text === "string" ? text : null;
  } catch { return null; }
}
