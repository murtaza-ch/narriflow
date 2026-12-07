/**
 * The upload fingerprint: SHA-256 of the file, read as a stream in a worker so
 * the page never holds the file in memory and never blocks on it. One worker
 * per file; the page terminates it to stop.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export type FingerprintRequest = { type: "hash"; file: Blob };
export type FingerprintAnswer =
  | { type: "progress"; bytes: number }
  | { type: "done"; hex: string }
  | { type: "error"; message: string };

const MIB = 1024 * 1024;

/**
 * Feeds `stream` chunk by chunk into one incremental SHA-256 and answers the
 * lowercase hex digest. `onProgress` gets the bytes read so far, at most about
 * 200 times per file, and once more at the end.
 */
export async function digestStream(
  stream: ReadableStream<Uint8Array>,
  { totalBytes = 0, onProgress }: { totalBytes?: number; onProgress?: (bytes: number) => void } = {},
): Promise<string> {
  const hash = sha256.create();
  const reader = stream.getReader();
  const step = Math.max(MIB, Math.ceil(totalBytes / 200));
  let bytes = 0;
  let reported = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
    bytes += value.byteLength;
    if (bytes - reported >= step) {
      reported = bytes;
      onProgress?.(bytes);
    }
  }
  onProgress?.(bytes);
  return bytesToHex(hash.digest());
}

interface WorkerScope {
  postMessage(message: FingerprintAnswer): void;
  onmessage: ((event: MessageEvent<FingerprintRequest>) => void) | null;
}

// Only inside a worker: importing this module elsewhere (tests) has no side effect.
if (typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope === "function") {
  const scope = globalThis as unknown as WorkerScope;
  scope.onmessage = (event) => {
    const { file } = event.data;
    digestStream(file.stream() as ReadableStream<Uint8Array>, {
      totalBytes: file.size,
      onProgress: (bytes) => scope.postMessage({ type: "progress", bytes }),
    }).then(
      (hex) => scope.postMessage({ type: "done", hex }),
      (error: unknown) =>
        scope.postMessage({ type: "error", message: error instanceof Error ? error.message : "The file could not be read." }),
    );
  };
}
