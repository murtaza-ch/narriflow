/**
 * The page's side of upload fingerprinting:
 * - Files up to 32 MiB use native hardware-accelerated `crypto.subtle.digest("SHA-256")`
 *   directly (~1 ms, zero Web Worker startup overhead).
 * - Larger files stream chunk-by-chunk in a dedicated Web Worker so the page never holds
 *   a multi-hundred-MB file in memory and reports progress smoothly.
 */
import type { FingerprintAnswer, FingerprintRequest } from "./fingerprint.worker";

const INLINE_HASH_MAX_BYTES = 32 * 1024 * 1024;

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

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/** The file's SHA-256 as lowercase hex. Rejects with an `AbortError` when `signal` aborts; any worker is terminated either way. */
export async function fingerprintFile(
  file: Blob,
  { onProgress, signal, createWorker }: FingerprintOptions = {},
): Promise<string> {
  if (signal?.aborted) throw abortError();
  // Fast native path for small/medium files (fonts, images, short clips) when no custom worker is injected.
  if (!createWorker && file.size <= INLINE_HASH_MAX_BYTES && typeof globalThis.crypto?.subtle?.digest === "function") {
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw abortError();
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
    if (signal?.aborted) throw abortError();
    onProgress?.(file.size);
    return toHex(digest);
  }
  const makeWorker = createWorker ?? pageWorker;
  return new Promise<string>((resolve, reject) => {
    const worker = makeWorker();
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
