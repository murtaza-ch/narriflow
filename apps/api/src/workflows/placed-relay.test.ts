import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { WakeMessage } from "@narriflow/validators/execution";
import type { ApiWorkerBindings } from "../worker-bindings";

mock.module("cloudflare:workflows", () => ({ NonRetryableError: class NonRetryableError extends Error {} }));
const { NonRetryableError } = await import("cloudflare:workflows");
const { createRelay, relayWake } = await import("./placed-relay");

const now = Date.parse("2026-12-22T10:00:00.000Z"), message: WakeMessage = { type: "deliver", dispatchId: crypto.randomUUID() };
beforeEach(() => { setSystemTime(now); });
afterEach(() => { setSystemTime(); });

/** `send` is what the consumer's side sent, so a test can change it before it arrives. */
function relay(run: (body: WakeMessage) => Promise<never | null> = async () => null) {
  const ran: WakeMessage[] = [], sent: Request[] = [];
  const receive = createRelay({ wake: async body => { ran.push(body); return run(body); }, command: async () => { throw new Error("not a command"); } });
  const env = { PROGRESS_CONNECT_KEY_ID: "k", PROGRESS_CONNECT_KEYS_JSON: JSON.stringify({ k: Buffer.alloc(32, 7).toString("base64url") }),
    PLACED_SELF: { fetch: async (request: Request) => { sent.push(request.clone() as Request); return (await receive(request, env))!; } } } as unknown as ApiWorkerBindings;
  return { env, ran, sent, receive };
}

test("a signed wake runs once, and any other path belongs to the API", async () => {
  const { env, ran, receive } = relay();
  expect(await relayWake(message, env)).toBeNull();
  expect(ran).toEqual([message]);
  expect(await receive(new Request("https://api.example/api/health"), env)).toBeNull();
});

test("a call without a fresh signature over its own body gets an empty 404 and runs nothing", async () => {
  const { env, ran, sent, receive } = relay();
  await relayWake(message, env);
  ran.length = 0;
  const genuine = sent[0]!, url = genuine.url, body = await genuine.clone().text(), signature = genuine.headers.get("X-Relay-Signature")!;
  const other = body.replace(message.dispatchId, crypto.randomUUID());
  const refused = [
    new Request(url), new Request(url, { method: "POST", body }),
    new Request(url, { method: "POST", body, headers: { "X-Relay-Signature": "" } }),
    new Request(url, { method: "POST", body, headers: { "X-Relay-Signature": "AAAA" } }),
    new Request(url, { method: "POST", body: other, headers: { "X-Relay-Signature": signature } }),
    new Request(url, { method: "POST", body: body + " ".repeat(9_000), headers: { "X-Relay-Signature": signature } }),
  ];
  for (const request of refused) {
    const response = (await receive(request, env))!;
    expect([response.status, await response.text()]).toEqual([404, ""]);
  }
  setSystemTime(now + 60_001);
  expect((await receive(genuine, env))!.status).toBe(404);
  expect(ran).toEqual([]);
});

test("a failure keeps its code, and an answer that can never change stays final", async () => {
  class WorkTimeout extends Error { override name = "WorkTimeout"; }
  await expect(relayWake(message, relay(async () => { throw new WorkTimeout(); }).env)).rejects.toMatchObject({ name: "WorkTimeout" });
  const final = await relayWake(message, relay(async () => { throw new NonRetryableError("wake_subject_refused:x"); }).env).catch(error => error);
  expect(final).toBeInstanceOf(NonRetryableError);
  expect(final.message).toBe("wake_subject_refused");
});

test("a relay that does not answer is a failure to retry", async () => {
  const { env } = relay();
  env.PLACED_SELF = { fetch: async () => new Response("busy", { status: 503 }) } as unknown as ApiWorkerBindings["PLACED_SELF"];
  await expect(relayWake(message, env)).rejects.toMatchObject({ name: "relay_503" });
});
