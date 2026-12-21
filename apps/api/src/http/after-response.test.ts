import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Context } from "hono";
import { afterResponse, createAfterResponse } from "./after-response";

const logs: string[] = [];
const warn = spyOn(console, "warn").mockImplementation((line: unknown) => { logs.push(String(line)); });
afterEach(() => { logs.length = 0; });

describe("work after the response", () => {
  test("hands the work's promise to waitUntil", async () => {
    const handed: Promise<unknown>[] = [];
    let ran = false;
    createAfterResponse((work) => { handed.push(work); })(async () => { ran = true; });
    await Promise.all(handed);
    expect(ran).toBe(true);
  });

  test("a synchronous throw from the work, or from waitUntil, is logged and never reaches the request", () => {
    const after = createAfterResponse(() => {});
    expect(() => after(() => { throw new Error("work exploded"); })).not.toThrow();
    const broken = createAfterResponse(() => { throw new Error("no execution context"); });
    expect(() => broken(async () => undefined)).not.toThrow();
    expect(logs.filter((line) => line.includes("after_response_failed"))).toHaveLength(2);
  });

  test("a rejected work is logged, not left unhandled", async () => {
    const handed: Promise<unknown>[] = [];
    createAfterResponse((work) => { handed.push(work); })(async () => { throw new Error("notify failed"); });
    await Promise.all(handed);
    expect(logs.some((line) => line.includes("after_response_failed"))).toBe(true);
  });

  test("in a request, the work goes to that request's own execution context; without one it is dropped", async () => {
    const handed: Promise<unknown>[] = [];
    let ran = 0;
    afterResponse(async () => { ran += 1; }, { executionCtx: { waitUntil: (work: Promise<unknown>) => handed.push(work) } } as unknown as Context);
    await Promise.all(handed);
    expect(ran).toBe(1);
    // Hono throws when the app was called without an execution context.
    const bare = { get executionCtx(): never { throw new Error("This context has no ExecutionContext"); } } as unknown as Context;
    expect(() => afterResponse(async () => { ran += 1; }, bare)).not.toThrow();
    expect(ran).toBe(1);
  });

  test("without an execution context the work is dropped", () => {
    let ran = false;
    createAfterResponse(null)(async () => { ran = true; });
    expect(ran).toBe(false);
  });
});

process.on("exit", () => warn.mockRestore());
