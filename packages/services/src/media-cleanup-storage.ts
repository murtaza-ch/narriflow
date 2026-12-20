import { AbortMultipartUploadCommand, ListMultipartUploadsCommand, S3Client } from "@aws-sdk/client-s3";
import { createFetchR2Client } from "./r2-fetch-client";
import type { ExecutionStorageConfig } from "./execution-storage";
import { MEDIA_CLEANUP_HTTP_TIMEOUT_MS, MEDIA_CLEANUP_PAGE_LIMIT, type MediaCleanupStorage } from "./media-cleanup-control";

export class MediaCleanupStorageError extends Error {
  constructor(readonly code: "cleanup_storage_configuration_invalid" | "cleanup_storage_key_invalid" | "cleanup_storage_unconfirmed") { super(code); }
}
/** The R2 Workers binding's delete. One call takes up to 1,000 keys and resolves
 * only once R2 has deleted every one; a missing key is a successful delete. */
export interface MediaCleanupBucket { delete(keys: string[]): Promise<void> }
const MULTIPART_CONCURRENCY = 8;

/** Small metadata HTTP only, always the configured R2 origin/bucket. Each key's
 * multipart inventory is drained first over the S3 API, which the binding cannot
 * list; an incomplete inventory keeps that key out of the DELETE. The keys left
 * are deleted in one binding call. */
export function createMediaCleanupStorage(config: ExecutionStorageConfig, bucket: MediaCleanupBucket, options: { client?: S3Client } = {}): MediaCleanupStorage {
  if (!/^[a-f0-9]{32}$/.test(config.accountId) || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket) || !config.accessKeyId || !config.secretAccessKey) throw new MediaCleanupStorageError("cleanup_storage_configuration_invalid");
  const client = options.client ?? createFetchR2Client(config, { requestTimeoutMs: MEDIA_CLEANUP_HTTP_TIMEOUT_MS, maxAttempts: 1 }), Bucket = config.bucket;
  async function drainUploads(storageKey: string, abortSignal: AbortSignal) {
    const uploads = await client.send(new ListMultipartUploadsCommand({ Bucket, Prefix: storageKey, MaxUploads: 9 }), { abortSignal });
    if (uploads.$metadata.httpStatusCode !== 200 || uploads.IsTruncated === undefined) throw new MediaCleanupStorageError("cleanup_storage_unconfirmed");
    const exact = (uploads.Uploads ?? []).filter(upload => upload.Key === storageKey);
    for (let offset = 0; offset < Math.min(exact.length, 8); offset += 4) await Promise.all(exact.slice(offset, offset + 4).map(async upload => {
      if (!upload.UploadId) throw new MediaCleanupStorageError("cleanup_storage_unconfirmed");
      try {
        const aborted = await client.send(new AbortMultipartUploadCommand({ Bucket, Key: storageKey, UploadId: upload.UploadId }), { abortSignal });
        if (![200, 204].includes(aborted.$metadata.httpStatusCode ?? 0)) throw new MediaCleanupStorageError("cleanup_storage_unconfirmed");
      }
      catch (error) { if ((error as { name?: string } | null)?.name !== "NoSuchUpload") throw error; }
    }));
    if (uploads.IsTruncated || exact.length > 8) throw new MediaCleanupStorageError("cleanup_storage_unconfirmed");
  }
  return { async deleteBatch(storageKeys, options) {
    const keys = [...new Set(storageKeys)];
    if (keys.length > MEDIA_CLEANUP_PAGE_LIMIT || keys.some(key => !/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,1023}$/.test(key) || key.split("/").some(part => !part || part === "." || part === ".."))) throw new MediaCleanupStorageError("cleanup_storage_key_invalid");
    const abortSignal = AbortSignal.any([options.signal, AbortSignal.timeout(MEDIA_CLEANUP_HTTP_TIMEOUT_MS)]), clear = new Set<string>();
    for (let offset = 0; offset < keys.length; offset += MULTIPART_CONCURRENCY) await Promise.all(keys.slice(offset, offset + MULTIPART_CONCURRENCY).map(async key => {
      try { await drainUploads(key, abortSignal); clear.add(key); } catch { /* Unconfirmed: this key is not deleted. */ }
    }));
    const drained = keys.filter(key => clear.has(key));
    if (!drained.length || abortSignal.aborted) return new Set();
    // The binding takes no signal. A late resolve after the abort is unconfirmed too.
    const aborted = new Promise<never>((_, reject) => abortSignal.addEventListener("abort", () => reject(new MediaCleanupStorageError("cleanup_storage_unconfirmed")), { once: true }));
    aborted.catch(() => undefined);
    try { await Promise.race([bucket.delete(drained), aborted]); }
    catch { return new Set(); }
    return new Set(drained);
  } };
}
