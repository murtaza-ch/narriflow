import { ListObjectsV2Command, type S3Client } from "@aws-sdk/client-s3";
import { createFetchR2Client } from "./r2-fetch-client";
import type { ExecutionStorageConfig } from "./execution-storage";
import { isClosureListingPrefix, type ClosureListingStorage } from "./workspace-closure-inventory";

const LISTING_TIMEOUT_MS = 30_000;

export class ClosureListingError extends Error {
  constructor(readonly code: "closure_listing_configuration_invalid" | "closure_listing_prefix_invalid" | "closure_listing_unconfirmed") { super(code); }
}

/**
 * The closure's one listing: a single ListObjectsV2 page of one closed owner's prefix, always the configured R2
 * bucket. It only finds keys; every delete still goes through Media Cleanup by exact key. It accepts only the owner
 * prefix shapes (`isClosureListingPrefix`), and anything other than a confirmed 200 response throws, so a failed or
 * timed-out listing can never read as empty.
 */
export function createClosureListingStorage(config: ExecutionStorageConfig, options: { client?: S3Client } = {}): ClosureListingStorage {
  if (!/^[a-f0-9]{32}$/.test(config.accountId) || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket) || !config.accessKeyId || !config.secretAccessKey)
    throw new ClosureListingError("closure_listing_configuration_invalid");
  const client = options.client ?? createFetchR2Client(config, { requestTimeoutMs: LISTING_TIMEOUT_MS, maxAttempts: 1 });
  return {
    async listPage(prefix, { continuationToken, limit }) {
      if (!isClosureListingPrefix(prefix)) throw new ClosureListingError("closure_listing_prefix_invalid");
      const response = await client.send(
        new ListObjectsV2Command({ Bucket: config.bucket, Prefix: prefix, MaxKeys: Math.max(1, Math.min(1000, Math.floor(limit))), ContinuationToken: continuationToken ?? undefined }),
        { abortSignal: AbortSignal.timeout(LISTING_TIMEOUT_MS) },
      );
      // A 200 alone is not a listing: an empty or partial body deserializes to no `Contents` and no `IsTruncated`.
      // Only a body that states `IsTruncated` and a `KeyCount` matching the keys it carries is confirmed.
      if (response.$metadata.httpStatusCode !== 200 || typeof response.IsTruncated !== "boolean" || typeof response.KeyCount !== "number" || (response.IsTruncated && !response.NextContinuationToken))
        throw new ClosureListingError("closure_listing_unconfirmed");
      const keys = (response.Contents ?? []).flatMap((object) => (object.Key ? [object.Key] : []));
      if (keys.length !== (response.Contents?.length ?? 0) || keys.length !== response.KeyCount) throw new ClosureListingError("closure_listing_unconfirmed");
      if (keys.some((key) => !key.startsWith(prefix))) throw new ClosureListingError("closure_listing_unconfirmed");
      return { keys, next: response.IsTruncated ? response.NextContinuationToken! : null };
    },
  };
}
