import { expect, test } from "bun:test";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { createClipSelectionStorage } from "./clip-selection-storage";
import { clipSelectionBytesHash } from "./clip-selection-input";

const config = { accountId: "a".repeat(32), bucket: "private", accessKeyId: "fixture", secretAccessKey: "fixture" };
test("selection objects use conditional writes, measured HEAD and exact bounded If-Match reads", async () => {
  const bytes = new TextEncoder().encode('{"frozen":true}'), sha256 = await clipSelectionBytesHash(bytes);
  const key = `projects/${crypto.randomUUID()}/selection/${crypto.randomUUID()}/${crypto.randomUUID()}/${sha256}.json`;
  let stored = false, puts = 0, reads = 0;
  const client = { async send(command: unknown) {
    if (command instanceof PutObjectCommand) {
      puts++; expect(command.input.IfNoneMatch).toBe("*"); expect(command.input.Metadata?.["selection-sha256"]).toBe(sha256);
      if (stored) throw { name: "PreconditionFailed", $metadata: { httpStatusCode: 412 } };
      stored = true; return { ETag: '"sealed"' };
    }
    if (command instanceof GetObjectCommand) {
      reads++; expect(command.input.IfMatch).toBe('"sealed"'); expect(command.input.Range).toBe(`bytes=0-${bytes.length - 1}`);
    }
    if (command instanceof HeadObjectCommand || command instanceof GetObjectCommand) return { ETag: '"sealed"', ContentLength: bytes.length, ContentType: "application/json", Metadata: { "selection-sha256": sha256 },
      Body: { transformToWebStream: () => new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) } };
    throw new Error("Unexpected storage command");
  } } as unknown as S3Client;
  const storage = createClipSelectionStorage(config, { client });
  expect(await storage.write(key, bytes)).toEqual({ etag: '"sealed"', byteLength: bytes.length, sha256 });
  expect(await storage.write(key, bytes)).toEqual({ etag: '"sealed"', byteLength: bytes.length, sha256 });
  expect(puts).toBe(2); expect(reads).toBe(1);
  expect(await storage.read({ storageKey: key, etag: '"sealed"', byteLength: bytes.length, sha256 })).toEqual(bytes);
  await expect(storage.read({ storageKey: "outside/input.json", etag: '"sealed"', byteLength: bytes.length, sha256 })).rejects.toThrow("reference");
  await expect(storage.write(key.replace(/\/[a-f0-9-]{36}\/([a-f0-9]{64}\.json)$/, "/$1"), bytes)).rejects.toThrow("reference");
  expect(reads).toBe(2);
});
test("a changed body or overlong stream cannot be accepted even when its reported HEAD length and checksum match", async () => {
  const bytes = new TextEncoder().encode('{"frozen":true}'), sha256 = await clipSelectionBytesHash(bytes);
  const key = `execution/1/clip_selection_window/${crypto.randomUUID()}/1/${crypto.randomUUID()}/${crypto.randomUUID()}/selection_window/${crypto.randomUUID()}/${sha256}.json`;
  for (const oversized of [false, true]) {
    let cancelled = false;
    const client = { async send() { return { ETag: '"sealed"', ContentLength: bytes.length, ContentType: "application/json", Metadata: { "selection-sha256": sha256 },
      Body: { transformToWebStream: () => new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(bytes.length + (oversized ? 1 : 0))); if (!oversized) controller.close(); }, cancel() { cancelled = true; } }) } }; } } as unknown as S3Client;
    const storage = createClipSelectionStorage(config, { client });
    await expect(storage.read({ storageKey: key, etag: '"sealed"', byteLength: bytes.length, sha256 })).rejects.toThrow("changed");
    expect(cancelled).toBe(oversized);
  }
});
test("a body in several chunks is read in order, and a short one or a changed byte in any chunk is refused", async () => {
  const bytes = new TextEncoder().encode('{"frozen":true,"words":[1,2,3]}'), sha256 = await clipSelectionBytesHash(bytes);
  const key = `projects/${crypto.randomUUID()}/selection/${crypto.randomUUID()}/${crypto.randomUUID()}/${sha256}.json`;
  const read = (body: Uint8Array) => createClipSelectionStorage(config, { client: { async send() { return { ETag: '"sealed"', ContentLength: bytes.length, ContentType: "application/json", Metadata: { "selection-sha256": sha256 },
    Body: { transformToWebStream: () => new ReadableStream({ start(controller) { for (let at = 0; at < body.length; at += 7) controller.enqueue(body.subarray(at, at + 7)); controller.close(); } }) } }; } } as unknown as S3Client })
    .read({ storageKey: key, etag: '"sealed"', byteLength: bytes.length, sha256 });
  expect(await read(bytes)).toEqual(bytes);
  await expect(read(bytes.subarray(0, -1))).rejects.toThrow("changed");
  for (const at of [0, 10, bytes.length - 1]) await expect(read(bytes.map((byte, index) => index === at ? byte ^ 1 : byte))).rejects.toThrow("changed");
});
test("a PUT without an answer keeps an object that was stored, and stays retryable when it was not", async () => {
  const bytes = new TextEncoder().encode('{"frozen":true}'), sha256 = await clipSelectionBytesHash(bytes);
  const key = `projects/${crypto.randomUUID()}/selection/${crypto.randomUUID()}/${crypto.randomUUID()}/${sha256}.json`;
  const lost = [{ name: "TimeoutError" }, { name: "AbortError" }, { name: "InternalError", $metadata: { httpStatusCode: 500 } }];
  const write = (error: unknown, storedHash: string | null) => {
    const signals: AbortSignal[] = [];
    const client = { async send(command: unknown, options: { abortSignal: AbortSignal }) {
      signals.push(options.abortSignal);
      if (command instanceof PutObjectCommand) throw error;
      if (!(command instanceof HeadObjectCommand)) throw new Error("Unexpected storage command");
      if (!storedHash) throw { name: "NotFound", $metadata: { httpStatusCode: 404 } };
      return { ETag: '"sealed"', ContentLength: bytes.length, ContentType: "application/json", Metadata: { "selection-sha256": storedHash } };
    } } as unknown as S3Client;
    return { signals, result: createClipSelectionStorage(config, { client }).write(key, bytes) };
  };
  for (const error of lost) {
    const found = write(error, sha256);
    expect(await found.result).toEqual({ etag: '"sealed"', byteLength: bytes.length, sha256 });
    expect(new Set(found.signals).size).toBe(2);
    await expect(write(error, null).result).rejects.toMatchObject({ code: "selection_storage_unavailable" });
    await expect(write(error, "0".repeat(64)).result).rejects.toThrow("changed");
  }
  const refused = write({ name: "AccessDenied", $metadata: { httpStatusCode: 403 } }, sha256);
  await expect(refused.result).rejects.toMatchObject({ code: "selection_storage_unavailable" });
  expect(refused.signals).toHaveLength(1);
});
