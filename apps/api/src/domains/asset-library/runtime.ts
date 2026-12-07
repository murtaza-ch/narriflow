import { getPrismaClient } from "@narriflow/db/client";
import { assetLibraryDeleteService } from "@narriflow/services/asset-library-delete";
import { AssetLibraryService, prismaAssetLibraryStore, r2AssetLibraryStorage } from "@narriflow/services/asset-library.service";
import { AssetUploadService, prismaAssetUploadStore, type AssetUploadStorage } from "@narriflow/services/asset-upload.service";
import { brandFontService } from "@narriflow/services/brand-font.service";
import { getNativeValidationService } from "@narriflow/services/native-validation-runtime";
import { copyObject, deleteObject, headObject, presignSingleUploadUrl } from "@narriflow/services/r2-storage";
import {
  validateAssetInWorker,
  WorkerImageInvalidError,
  type WorkerAssetStorage,
  type WorkerImageProcessor,
} from "@narriflow/services/worker-asset-validation";
import type { ByteRangeSource } from "@narriflow/services/worker-media-inspector";
import type { ApiConfig } from "../../config";
import type { AssetLibraryRouteDeps, AssetUploadCompleteOptions } from "./routes";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("Asset Library database client is unavailable");
  return prisma;
}

const isMissingObject = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;

/** Cloudflare Images error codes that indicate the input image itself is corrupt, malformed, or unsupported. */
const INVALID_IMAGE_CODES = new Set([9401, 9402, 9403, 9404, 9412, 9413, 9420, 9421, 9429]);

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function createWorkerImageProcessor(images: ImagesBinding): WorkerImageProcessor {
  const wrap = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const code = typeof (error as { code?: unknown })?.code === "number" ? (error as { code: number }).code : null;
      if (code !== null && INVALID_IMAGE_CODES.has(code)) {
        throw new WorkerImageInvalidError();
      }
      throw error;
    }
  };

  return {
    toWebpThumbnail: (bytes, { maxSide, quality, anim }) =>
      wrap(async () => {
        const result = await images
          .input(bytesStream(bytes))
          .transform({ width: maxSide, height: maxSide, fit: "scale-down" })
          .output({ format: "image/webp", quality, ...(anim !== undefined ? { anim } : {}) });
        return new Uint8Array(await result.response().arrayBuffer());
      }),
    gifToPng: (bytes) =>
      wrap(async () => {
        const result = await images.input(bytesStream(bytes)).output({ format: "image/png", anim: false });
        return new Uint8Array(await result.response().arrayBuffer());
      }),
  };
}

function createR2WorkerStorage(bucket: R2Bucket): WorkerAssetStorage {
  const ifMatch = (etag?: string) => (etag ? new Headers({ "If-Match": etag }) : undefined);
  return {
    async getBytes(key, options) {
      const object = await bucket.get(key, options?.etag ? { onlyIf: ifMatch(options.etag) } : undefined);
      if (!object || !("body" in object)) return null;
      return new Uint8Array(await object.arrayBuffer());
    },
    async getStream(key, options) {
      const object = await bucket.get(key, options?.etag ? { onlyIf: ifMatch(options.etag) } : undefined);
      if (!object || !("body" in object)) return null;
      return object.body;
    },
    rangeSource(key, size, options): ByteRangeSource {
      return {
        size,
        async read(offset, length) {
          const clampedOffset = Math.max(0, Math.min(offset, size));
          const clampedLength = Math.max(0, Math.min(length, size - clampedOffset));
          if (clampedLength === 0) return new Uint8Array(0);
          const object = await bucket.get(key, {
            range: { offset: clampedOffset, length: clampedLength },
            ...(options?.etag ? { onlyIf: ifMatch(options.etag) } : {}),
          });
          if (!object || !("body" in object)) return new Uint8Array(0);
          return new Uint8Array(await object.arrayBuffer());
        },
      };
    },
    async putBytes(key, bytes, { contentType, sha256 }) {
      await bucket.put(key, bytes, { httpMetadata: { contentType }, sha256 });
    },
    async copyObject({ sourceKey, destinationKey, sourceIfMatch }) {
      await copyObject({ sourceKey, destinationKey, sourceIfMatch });
    },
    async deleteObject(key) {
      await bucket.delete(key);
    },
  };
}

/** R2 for the upload offer (signed PUT) and `complete` (direct R2 binding HEAD when available, S3 fallback otherwise). */
function createAssetUploadStorage(bucket?: R2Bucket): AssetUploadStorage {
  return {
    async head(key) {
      if (bucket) {
        const object = await bucket.head(key);
        if (!object) return null;
        return { etag: object.httpEtag, sizeBytes: object.size, contentType: object.httpMetadata?.contentType ?? null };
      }
      try {
        const object = await headObject(key);
        return { etag: object.etag, sizeBytes: object.sizeBytes, contentType: object.contentType };
      } catch (error) {
        if (isMissingObject(error)) return null;
        throw error;
      }
    },
    presignPut: ({ key, contentType, expiresInSeconds }) =>
      presignSingleUploadUrl({ key, contentType, expiresIn: expiresInSeconds }),
    async deleteObject(key) {
      if (bucket) {
        await bucket.delete(key);
        return;
      }
      await deleteObject(key);
    },
  };
}

/**
 * Production wiring of the Asset Library routes. The database client belongs to the invocation, so the services
 * that hold a store are built per call.
 */
export function createAssetLibraryRouteDeps(_config: ApiConfig): AssetLibraryRouteDeps {
  const uploads = (bindings?: AssetUploadCompleteOptions["bindings"]) => {
    const bucket = bindings?.bucket as R2Bucket | undefined;
    const images = bindings?.images as ImagesBinding | undefined;
    return new AssetUploadService(prismaAssetUploadStore(database()), {
      storage: createAssetUploadStorage(bucket),
      validation: getNativeValidationService(),
      ...(bucket
        ? {
            validateDirect: (request) =>
              validateAssetInWorker(request, {
                storage: createR2WorkerStorage(bucket),
                images: images ? createWorkerImageProcessor(images) : null,
              }),
          }
        : {}),
    });
  };
  const library = () => new AssetLibraryService(prismaAssetLibraryStore(database()), { storage: r2AssetLibraryStorage });
  return {
    uploads: {
      offer: (scope, input) => uploads().offer(scope, input),
      complete: (scope, id, options) => uploads(options?.bindings).complete(scope, id, { poster: options?.poster ?? null }),
      cancel: (scope, id) => uploads().cancel(scope, id),
    },
    library: {
      summary: (scope) => library().summary(scope),
      listMedia: (scope, query) => library().listMedia(scope, query),
      getMedia: (scope, target) => library().getMedia(scope, target),
      mediaAccess: (scope, input) => library().mediaAccess(scope, input),
      fontAccess: (scope, id) => library().fontAccess(scope, id),
    },
    deletes: assetLibraryDeleteService,
    fonts: brandFontService,
  };
}
