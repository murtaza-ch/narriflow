/**
 * The page's side of the fingerprint worker: start one worker per file, relay
 * its progress, and terminate it when the digest arrives or the caller stops.
 */
import type { FingerprintAnswer, FingerprintRequest } from "./fingerprint.worker";

export interface FingerprintWorkerPort {
  postMessage(message: FingerprintRequest): void;
  onmessage: ((event: MessageEvent<FingerprintAnswer>) => void) | null;
  onerror: ((event: unknown) => void) | null;
  terminate(): void;
}

export interface FingerprintOptions {
  onProgress?: (bytes: number) => void;
  signal?: AbortSignal;
  createWorker?: () => FingerprintWorkerPort;
}

function pageWorker(): FingerprintWorkerPort {
  return new Worker(new URL("./fingerprint.worker.ts", import.meta.url), {
    type: "module",
    name: "asset-fingerprint",
  }) as unknown as FingerprintWorkerPort;
}

function abortError(): DOMException {
  return new DOMException("The fingerprint was stopped.", "AbortError");
}

/** The file's SHA-256 as lowercase hex. Rejects with an `AbortError` when `signal` aborts; the worker is gone either way. */
export function fingerprintFile(file: Blob, { onProgress, signal, createWorker = pageWorker }: FingerprintOptions = {}): Promise<string> {
  if (signal?.aborted) return Promise.reject(abortError());
  return new Promise<string>((resolve, reject) => {
    const worker = createWorker();
    const finish = () => {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      finish();
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.type === "progress") onProgress?.(data.bytes);
      else if (data.type === "done") {
        finish();
        resolve(data.hex);
      } else {
        finish();
        reject(new Error(data.message));
      }
    };
    worker.onerror = () => {
      finish();
      reject(new Error("The file could not be read."));
    };
    worker.postMessage({ type: "hash", file });
  });
}
