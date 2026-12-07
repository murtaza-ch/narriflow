import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { type FingerprintWorkerPort, fingerprintFile } from "./fingerprint";
import { type FingerprintAnswer, type FingerprintRequest, digestStream } from "./fingerprint.worker";

const MIB = 1024 * 1024;

function bytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) out[index] = (index * 31 + 7) & 0xff;
  return out;
}

describe("digestStream", () => {
  test("a known small blob hashes to its SHA-256", async () => {
    const blob = new Blob(["hello world"]);
    expect(await digestStream(blob.stream())).toBe("b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9");
  });

  test("is fed in chunks, reports progress, and matches the whole-file digest", async () => {
    const data = bytes(3 * MIB + 123);
    const chunkSize = 256 * 1024;
    let pulls = 0;
    let offset = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= data.length) {
          controller.close();
          return;
        }
        pulls += 1;
        controller.enqueue(data.subarray(offset, offset + chunkSize));
        offset += chunkSize;
      },
    });
    const progress: number[] = [];
    const hex = await digestStream(stream, { totalBytes: data.length, onProgress: (read) => progress.push(read) });
    expect(hex).toBe(createHash("sha256").update(data).digest("hex"));
    expect(pulls).toBe(Math.ceil(data.length / chunkSize));
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toBe(data.length);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
  });
});

class FakeWorker implements FingerprintWorkerPort {
  onmessage: ((event: MessageEvent<FingerprintAnswer>) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  sent: FingerprintRequest[] = [];
  terminated = false;
  postMessage(message: FingerprintRequest) {
    this.sent.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  answer(message: FingerprintAnswer) {
    this.onmessage?.({ data: message } as MessageEvent<FingerprintAnswer>);
  }
}

describe("fingerprintFile", () => {
  test("hands the file to a worker, relays progress, and ends the worker with the digest", async () => {
    const worker = new FakeWorker();
    const file = new Blob(["abc"]);
    const progress: number[] = [];
    const digest = fingerprintFile(file, { createWorker: () => worker, onProgress: (read) => progress.push(read) });
    expect(worker.sent).toEqual([{ type: "hash", file }]);
    worker.answer({ type: "progress", bytes: 2 });
    worker.answer({ type: "done", hex: "ff" });
    expect(await digest).toBe("ff");
    expect(progress).toEqual([2]);
    expect(worker.terminated).toBe(true);
  });

  test("stops the worker when told", async () => {
    const worker = new FakeWorker();
    const controller = new AbortController();
    const digest = fingerprintFile(new Blob(["abc"]), { createWorker: () => worker, signal: controller.signal });
    controller.abort();
    await expect(digest).rejects.toThrow("stopped");
    expect(worker.terminated).toBe(true);
  });

  test("a read error in the worker rejects", async () => {
    const worker = new FakeWorker();
    const digest = fingerprintFile(new Blob(["abc"]), { createWorker: () => worker });
    worker.answer({ type: "error", message: "NotReadableError" });
    await expect(digest).rejects.toThrow("NotReadableError");
    expect(worker.terminated).toBe(true);
  });
});
