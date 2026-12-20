import { expect, test } from "bun:test";
import { AbortMultipartUploadCommand, ListMultipartUploadsCommand, type S3Client } from "@aws-sdk/client-s3";
import { createMediaCleanupStorage, type MediaCleanupBucket } from "./media-cleanup-storage";

const config = { accountId: "a".repeat(32), bucket: "private", accessKeyId: "fixture", secretAccessKey: "fixture" };
const signal = () => new AbortController().signal;
function bucket(fail = false) {
  const calls: string[][] = [];
  const value: MediaCleanupBucket = { async delete(keys) { calls.push([...keys]); if (fail) throw new Error("lost binding response"); } };
  return { value, calls };
}
const empty = { $metadata: { httpStatusCode: 200 }, Uploads: [], IsTruncated: false };

test("each key's MPUs are drained, then the keys are deleted in one binding call", async () => {
  const key = `execution/1/clip_preparation/${crypto.randomUUID()}/clip_preview/test.mp4`, other = "projects/known/other.mp4";
  const sent: unknown[] = [], r2 = bucket();
  const storage = createMediaCleanupStorage(config, r2.value, { client: { async send(command: unknown, options: { abortSignal: AbortSignal }) {
    sent.push(command); expect(options.abortSignal).toBeInstanceOf(AbortSignal);
    if (command instanceof ListMultipartUploadsCommand) {
      expect(command.input.MaxUploads).toBe(9);
      return command.input.Prefix === key ? { $metadata: { httpStatusCode: 200 }, Uploads: [{ Key: key, UploadId: "known" }, { Key: `${key}.unrelated`, UploadId: "other" }], IsTruncated: false } : empty;
    }
    if (command instanceof AbortMultipartUploadCommand) { expect(command.input).toMatchObject({ Key: key, UploadId: "known" }); return { $metadata: { httpStatusCode: 204 } }; }
    throw new Error("unexpected");
  } } as unknown as S3Client });
  expect(await storage.deleteBatch([key, other, key], { signal: signal() })).toEqual(new Set([key, other]));
  expect(sent).toHaveLength(3);
  expect(r2.calls).toEqual([[key, other]]);
  await expect(storage.deleteBatch(["../outside"], { signal: signal() })).rejects.toMatchObject({ code: "cleanup_storage_key_invalid" });
  expect(r2.calls).toHaveLength(1);
});

test("a truncated or failed MPU inventory keeps only that key out of the delete", async () => {
  const r2 = bucket();
  const storage = createMediaCleanupStorage(config, r2.value, { client: { async send(command: unknown) {
    if (!(command instanceof ListMultipartUploadsCommand)) throw new Error("unexpected");
    if (command.input.Prefix === "projects/a.mp4") return { ...empty, IsTruncated: true };
    if (command.input.Prefix === "projects/b.mp4") throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
    return empty;
  } } as unknown as S3Client });
  expect(await storage.deleteBatch(["projects/a.mp4", "projects/b.mp4", "projects/c.mp4"], { signal: signal() })).toEqual(new Set(["projects/c.mp4"]));
  expect(r2.calls).toEqual([["projects/c.mp4"]]);
});

test("a binding delete that throws acknowledges nothing", async () => {
  const r2 = bucket(true);
  const storage = createMediaCleanupStorage(config, r2.value, { client: { async send() { return empty; } } as unknown as S3Client });
  expect(await storage.deleteBatch(["projects/a.mp4", "projects/b.mp4"], { signal: signal() })).toEqual(new Set());
  expect(r2.calls).toEqual([["projects/a.mp4", "projects/b.mp4"]]);
});

test("a batch over the page limit is refused before any request", async () => {
  const r2 = bucket();
  const storage = createMediaCleanupStorage(config, r2.value, { client: { async send() { throw new Error("unexpected"); } } as unknown as S3Client });
  await expect(storage.deleteBatch(Array.from({ length: 101 }, (_, index) => `projects/${index}.mp4`), { signal: signal() })).rejects.toMatchObject({ code: "cleanup_storage_key_invalid" });
  expect(r2.calls).toHaveLength(0);
});

test("a listing that stalls to the drain cutoff holds back only its own key; the ready key is deleted", async () => {
  const r2 = bucket(), started = performance.now();
  // The stalled listing ignores its signal, as a hung socket might.
  const storage = createMediaCleanupStorage(config, r2.value, { drainBudgetMs: 50, client: { async send(command: unknown) {
    if (!(command instanceof ListMultipartUploadsCommand)) throw new Error("unexpected");
    return command.input.Prefix === "projects/stalled.mp4" ? new Promise(() => {}) : empty;
  } } as unknown as S3Client });
  expect(await storage.deleteBatch(["projects/ready.mp4", "projects/stalled.mp4"], { signal: signal() })).toEqual(new Set(["projects/ready.mp4"]));
  expect(r2.calls).toEqual([["projects/ready.mp4"]]);
  expect(performance.now() - started).toBeLessThan(5_000);
});

test("keys in waves after the drain cutoff are not started, and an expired outer budget sends no DELETE", async () => {
  const r2 = bucket(), listed: string[] = [];
  const keys = Array.from({ length: 9 }, (_, index) => `projects/${index}.mp4`);
  const storage = createMediaCleanupStorage(config, r2.value, { drainBudgetMs: 50, client: { async send(command: unknown) {
    if (!(command instanceof ListMultipartUploadsCommand)) throw new Error("unexpected");
    listed.push(command.input.Prefix!);
    // The whole first wave of eight runs into the cutoff; only key 0 clears in time.
    return command.input.Prefix === "projects/0.mp4" ? empty : new Promise(() => {});
  } } as unknown as S3Client });
  expect(await storage.deleteBatch(keys, { signal: signal() })).toEqual(new Set(["projects/0.mp4"]));
  expect(listed).toHaveLength(8);
  const expired = new AbortController(); expired.abort();
  expect(await storage.deleteBatch(["projects/0.mp4"], { signal: expired.signal })).toEqual(new Set());
  expect(r2.calls).toEqual([["projects/0.mp4"]]);
});

test("a wave of stalled listings costs only the per-key cap, so a later healthy key is listed and deleted", async () => {
  const r2 = bucket(), listed: string[] = [];
  const stalled = Array.from({ length: 8 }, (_, index) => `projects/stalled-${index}.mp4`), healthy = "projects/healthy.mp4";
  const storage = createMediaCleanupStorage(config, r2.value, { drainBudgetMs: 2_000, keyDrainMs: 20, client: { async send(command: unknown) {
    if (!(command instanceof ListMultipartUploadsCommand)) throw new Error("unexpected");
    listed.push(command.input.Prefix!);
    return command.input.Prefix === healthy ? empty : new Promise(() => {});
  } } as unknown as S3Client });
  // A retry orders the same eight stalled keys first; the healthy key still runs.
  for (const keys of [[...stalled, healthy], [...stalled, healthy]]) {
    expect(await storage.deleteBatch(keys, { signal: signal() })).toEqual(new Set([healthy]));
  }
  expect(listed.filter(key => key === healthy)).toHaveLength(2);
  expect(r2.calls).toEqual([[healthy], [healthy]]);
});
