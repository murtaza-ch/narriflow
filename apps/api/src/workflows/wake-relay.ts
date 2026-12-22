import { createHmac, timingSafeEqual } from "node:crypto";
import { NonRetryableError } from "cloudflare:workflows";
import { readBoundedBody } from "@narriflow/services/bounded-body";
import { loadProgressTicketKeys } from "@narriflow/services/progress-ticket";
import { wakeMessageSchema, type WakeMessage } from "@narriflow/validators/execution";
import { z } from "zod";
import type { ApiWorkerBindings } from "../worker-bindings";
import { workerServiceEnvironment } from "../worker-services";
import { failureCode, withTimeout } from "./scheduler";

/** Send this and acknowledge the current message; null when the message is finished. */
export type WakeNext = { body: WakeMessage; delayMs: number } | null;
export type RunWake = (body: WakeMessage, env: ApiWorkerBindings) => Promise<WakeNext>;

const RELAY_PATH = "/internal/wake";
const SIGNATURE = "X-Wake-Signature";
const MAX_BODY_BYTES = 8_192;
const MAX_AGE_MS = 60_000;
/** Above every budget the handler gives itself. It ends a call whose answer was lost. */
const RELAY_TIMEOUT_MS = 10 * 60_000;

const requestSchema = z.strictObject({ sentAt: z.number().int(), message: wakeMessageSchema });
const answerSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("done"), next: z.strictObject({ body: wakeMessageSchema, delayMs: z.number() }).nullable() }),
  z.strictObject({ status: z.literal("rejected"), errorCode: z.string() }),
  z.strictObject({ status: z.literal("failed"), errorCode: z.string() }),
]);
type Answer = z.infer<typeof answerSchema>;

/** The handler failed near the database. `name` is its own error code, which the consumer logs. */
class WakeRelayError extends Error {
  constructor(code: string) { super(code); this.name = code; }
}

/** The progress ticket keys belong to this Worker alone. The prefix keeps the two uses apart. */
function signature(env: ApiWorkerBindings, body: string): Buffer {
  const { activeKeyId, keys } = loadProgressTicketKeys(workerServiceEnvironment(env));
  return createHmac("sha256", keys[activeKeyId]!).update(`wake1.${body}`).digest();
}

/** Runs a wake in this Worker's own `fetch`. Cloudflare starts a Queue consumer anywhere in the world
 * and applies `placement` to `fetch` alone, so a consumer's own statements each cross a continent. */
export const relayWake: RunWake = async (message, env) => {
  const body = JSON.stringify({ sentAt: Date.now(), message } satisfies z.infer<typeof requestSchema>);
  const request = new Request(`https://api.internal${RELAY_PATH}`, { method: "POST", body, headers: { "Content-Type": "application/json", [SIGNATURE]: signature(env, body).toString("base64url") } });
  const answer = await withTimeout(env.PLACED_SELF.fetch(request).then(async response => {
    if (response.ok) return answerSchema.parse(await response.json());
    await response.body?.cancel();
    throw new WakeRelayError(`wake_relay_${response.status}`);
  }), RELAY_TIMEOUT_MS);
  if (answer.status === "rejected") throw new NonRetryableError(answer.errorCode);
  if (answer.status === "failed") throw new WakeRelayError(answer.errorCode);
  return answer.next;
};

/** Answers a relayed wake, and null for any other request. An unsigned call gets the 404 of an unknown path. */
export function createWakeRelay(run: RunWake) {
  return async (request: Request, env: ApiWorkerBindings): Promise<Response | null> => {
    if (new URL(request.url).pathname !== RELAY_PATH) return null;
    const message = await verified(request, env);
    if (!message) return new Response(null, { status: 404 });
    return Response.json(await answer(message, env));
  };
  async function answer(message: WakeMessage, env: ApiWorkerBindings): Promise<Answer> {
    try { return { status: "done", next: await run(message, env) }; }
    catch (failure) {
      return failure instanceof NonRetryableError ? { status: "rejected", errorCode: failure.message.split(":")[0]! } : { status: "failed", errorCode: failureCode(failure) };
    }
  }
}

async function verified(request: Request, env: ApiWorkerBindings): Promise<WakeMessage | null> {
  const given = request.headers.get(SIGNATURE);
  if (request.method !== "POST" || !given) return null;
  const read = await readBoundedBody(request.body, MAX_BODY_BYTES);
  if (read.kind !== "ok") return null;
  const body = new TextDecoder().decode(read.bytes), expected = signature(env, body), actual = Buffer.from(given, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const parsed = requestSchema.safeParse(JSON.parse(body));
  return parsed.success && Math.abs(Date.now() - parsed.data.sentAt) <= MAX_AGE_MS ? parsed.data.message : null;
}
