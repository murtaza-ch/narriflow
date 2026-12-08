import { getPrismaClient } from "@narriflow/db/client";
import { assetLibraryDeleteService } from "@narriflow/services/asset-library-delete";
import { AssetLibraryService, prismaAssetLibraryStore, r2AssetLibraryStorage } from "@narriflow/services/asset-library.service";
import { AssetUploadService, prismaAssetUploadStore, type AssetUploadStorage } from "@narriflow/services/asset-upload.service";
import { brandFontService } from "@narriflow/services/brand-font.service";
import {
  deleteObject,
  headObject,
  presignSingleUploadUrl,
  putObjectBytes,
  readObjectBytes,
  readObjectPrefix,
} from "@narriflow/services/r2-storage";
import type { ApiConfig } from "../../config";
import type { AssetLibraryRouteDeps } from "./routes";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("Asset Library database client is unavailable");
  return prisma;
}

const isMissingObject = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;

/** R2 through its S3 API: the signed PUT carries the length and SHA-256, and HEAD returns the checksum R2 verified. */
const assetUploadStorage: AssetUploadStorage = {
  presignPut: ({ key, contentType, sizeBytes, sha256Base64, expiresInSeconds }) =>
    presignSingleUploadUrl({ key, contentType, expiresIn: expiresInSeconds, contentLength: sizeBytes, checksumSha256: sha256Base64 }),
  async head(key) {
    try {
      const object = await headObject(key, { checksum: true });
      return {
        sizeBytes: object.sizeBytes ?? 0,
        sha256: object.checksumSha256 ? Buffer.from(object.checksumSha256, "base64").toString("hex") : null,
      };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  },
  readPrefix: (key, length) => readObjectPrefix(key, length),
  read: async (key, maxBytes) => new Uint8Array(await readObjectBytes(key, maxBytes)),
  async put(key, bytes, contentType) {
    await putObjectBytes({ key, bytes, contentType });
  },
  async deleteObject(key) {
    await deleteObject(key);
  },
};

/**
 * Production wiring of the Asset Library routes. The database client belongs to the invocation, so the services
 * that hold a store are built per call.
 */
export function createAssetLibraryRouteDeps(_config: ApiConfig): AssetLibraryRouteDeps {
  const uploads = () => new AssetUploadService(prismaAssetUploadStore(database()), { storage: assetUploadStorage });
  const library = () => new AssetLibraryService(prismaAssetLibraryStore(database()), { storage: r2AssetLibraryStorage });
  return {
    uploads: {
      offer: (scope, input) => uploads().offer(scope, input),
      complete: (scope, id, body) => uploads().complete(scope, id, body),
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
