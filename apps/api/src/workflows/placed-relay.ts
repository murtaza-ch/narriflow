import { createHmac, timingSafeEqual } from "node:crypto";
import { NonRetryableError } from "cloudflare:workflows";
import { readBoundedBody } from "@narriflow/services/bounded-body";
import { loadProgressTicketKeys } from "@narriflow/services/progress-ticket";
import { wakeMessageSchema, type WakeMessage } from "@narriflow/validators/execution";
import { z } from "zod";
import type { ApiWorkerBindings } from "../worker-bindings";
import { workerServiceEnvironment } from "../worker-services";
import { type WorkflowCommand, workflowCommandSchema, type WorkflowDirective, workflowDirectiveSchema } from "./protocol";
import { failureCode, withTimeout } from "./scheduler";

/** Send this and acknowledge the current message; null when the message is finished. */
export type WakeNext = { body: WakeMessage; delayMs: number } | null;
export type RunWake = (body: WakeMessage, env: ApiWorkerBindings) => Promise<WakeNext>;
export type RunCommand = (command: WorkflowCommand, env: ApiWorkerBindings) => Promise<WorkflowDirective>;

const RELAY_PATH = "/internal/relay";
const SIGNATURE = "X-Relay-Signature";
const MAX_BODY_BYTES = 8_192;
const MAX_AGE_MS = 60_000;
/** Above every budget a relayed handler gives itself. It ends a call whose answer was lost. */
const RELAY_TIMEOUT_MS = 10 * 60_000;

const workSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("wake"), message: wakeMessageSchema }),
  z.strictObject({ type: z.literal("command"), command: workflowCommandSchema }),
]);
type Work = z.infer<typeof workSchema>;
const requestSchema = z.strictObject({ sentAt: z.number().int(), work: workSchema });
const nextSchema = z.strictObject({ body: wakeMessageSchema, delayMs: z.number() }).nullable();
const answerSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("done"), result: z.unknown() }),
  z.strictObject({ status: z.literal("rejected"), errorCode: z.string() }),
  z.strictObject({ status: z.literal("failed"), errorCode: z.string() }),
]);
type Answer = z.infer<typeof answerSchema>;

/** The handler failed near the database. `name` is its own error code, which the caller logs. */
class RelayError extends Error {
  constructor(code: string) { super(code); this.name = code; }
}

/** The progress ticket keys belong to this Worker alone. The prefix keeps the two uses apart. */
function signature(env: ApiWorkerBindings, body: string): Buffer {
  const { activeKeyId, keys } = loadProgressTicketKeys(workerServiceEnvironment(env));
  return createHmac("sha256", keys[activeKeyId]!).update(`relay1.${body}`).digest();
}

/** Runs background work in this Worker's own `fetch`. Cloudflare starts a Queue consumer or a Workflow
 * step anywhere in the world and applies `placement` to `fetch` alone, so each statement of theirs can
 * cross a continent. The calls also spread over many isolates, so work that waits on a provider does
 * not keep a Database Slot from its neighbours. */
async function relay(work: Work, env: ApiWorkerBindings): Promise<unknown> {
  const body = JSON.stringify({ sentAt: Date.now(), work } satisfies z.infer<typeof requestSchema>);
  const request = new Request(`https://api.internal${RELAY_PATH}`, { method: "POST", body, headers: { "Content-Type": "application/json", [SIGNATURE]: signature(env, body).toString("base64url") } });
  const answer = await withTimeout(env.PLACED_SELF.fetch(request).then(async response => {
    if (response.ok) return answerSchema.parse(await response.json());
    await response.body?.cancel();
    throw new RelayError(`relay_${response.status}`);
  }), RELAY_TIMEOUT_MS);
  if (answer.status === "rejected") throw new NonRetryableError(answer.errorCode);
  if (answer.status === "failed") throw new RelayError(answer.errorCode);
  return answer.result;
}
export const relayWake: RunWake = async (message, env) => nextSchema.parse(await relay({ type: "wake", message }, env));
export const relayCommand: RunCommand = async (command, env) => workflowDirectiveSchema.parse(await relay({ type: "command", command }, env));

/** Answers a relayed call, and null for any other request. An unsigned call gets the 404 of an unknown path. */
export function createRelay(run: { wake: RunWake; command: RunCommand }) {
  return async (request: Request, env: ApiWorkerBindings): Promise<Response | null> => {
    if (new URL(request.url).pathname !== RELAY_PATH) return null;
    const work = await verified(request, env);
    if (!work) return new Response(null, { status: 404 });
    return Response.json(await answer(work, env));
  };
  async function answer(work: Work, env: ApiWorkerBindings): Promise<Answer> {
    try { return { status: "done", result: await (work.type === "wake" ? run.wake(work.message, env) : run.command(work.command, env)) }; }
    catch (failure) {
      return failure instanceof NonRetryableError ? { status: "rejected", errorCode: failure.message.split(":")[0]! } : { status: "failed", errorCode: failureCode(failure) };
    }
  }
}

async function verified(request: Request, env: ApiWorkerBindings): Promise<Work | null> {
  const given = request.headers.get(SIGNATURE);
  if (request.method !== "POST" || !given) return null;
  const read = await readBoundedBody(request.body, MAX_BODY_BYTES);
  if (read.kind !== "ok") return null;
  const body = new TextDecoder().decode(read.bytes), expected = signature(env, body), actual = Buffer.from(given, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const parsed = requestSchema.safeParse(JSON.parse(body));
  return parsed.success && Math.abs(Date.now() - parsed.data.sentAt) <= MAX_AGE_MS ? parsed.data.work : null;
}
