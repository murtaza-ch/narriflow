import { describe, expect, test } from "bun:test";
import { createMetricsCache } from "./metrics-cache";

/** A read that finishes when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("metrics cache", () => {
  test("serves an answer for its lifetime, per key, then reads again", async () => {
    let clock = 0;
    let reads = 0;
    const cached = createMetricsCache({ ttlMs: 1000, now: () => clock });
    const read = async () => ++reads;
    expect(await cached("a", read)).toBe(1);
    clock = 999;
    expect(await cached("a", read)).toBe(1);
    expect(await cached("b", read)).toBe(2);
    clock = 1000;
    expect(await cached("a", read)).toBe(3);
  });

  test("concurrent misses share one read, and a failure is not kept", async () => {
    let reads = 0;
    const cached = createMetricsCache();
    const first = deferred<string>();
    const read = () => {
      reads += 1;
      return first.promise;
    };
    const results = Promise.allSettled([cached("a", read), cached("a", read)]);
    first.reject(new Error("database down"));
    expect((await results).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(reads).toBe(1);
    expect(await cached("a", async () => "again")).toBe("again");
  });

  test("stops waiting for a read that never settles", async () => {
    const cached = createMetricsCache({ followMs: 5 });
    void cached("a", () => new Promise<string>(() => {}));
    expect(await cached("a", async () => "own read")).toBe("own read");
    expect(await cached("a", async () => "unused")).toBe("own read");
  });
});
