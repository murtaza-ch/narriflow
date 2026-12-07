import { getPrismaClient } from "@narriflow/db/client";
import { assetLibraryDeleteService } from "@narriflow/services/asset-library-delete";
import { AssetLibraryService, prismaAssetLibraryStore, r2AssetLibraryStorage } from "@narriflow/services/asset-library.service";
import { AssetUploadService, prismaAssetUploadStore, type AssetUploadStorage } from "@narriflow/services/asset-upload.service";
import { brandFontService } from "@narriflow/services/brand-font.service";
import { getNativeValidationService } from "@narriflow/services/native-validation-runtime";
import { headObject, presignSingleUploadUrl } from "@narriflow/services/r2-storage";
import type { ApiConfig } from "../../config";
import type { AssetLibraryRouteDeps } from "./routes";

function database() {
  const prisma = getPrismaClient();
  if (!prisma) throw new Error("Asset Library database client is unavailable");
  return prisma;
}

const isMissingObject = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404;

/** R2 for the upload offer (signed PUT) and `complete` (HEAD; a missing object is null). */
const r2AssetUploadStorage: AssetUploadStorage = {
  async head(key) {
    try {
      const object = await headObject(key);
      return { etag: object.etag, sizeBytes: object.sizeBytes, contentType: object.contentType };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  },
  presignPut: ({ key, contentType, expiresInSeconds }) => presignSingleUploadUrl({ key, contentType, expiresIn: expiresInSeconds }),
};

/**
 * Production wiring of the Asset Library routes. The database client belongs to the invocation, so the services
 * that hold a store are built per call.
 */
export function createAssetLibraryRouteDeps(_config: ApiConfig): AssetLibraryRouteDeps {
  const uploads = () =>
    new AssetUploadService(prismaAssetUploadStore(database()), { storage: r2AssetUploadStorage, validation: getNativeValidationService() });
  const library = () => new AssetLibraryService(prismaAssetLibraryStore(database()), { storage: r2AssetLibraryStorage });
  return {
    uploads: {
      offer: (scope, input) => uploads().offer(scope, input),
      complete: (scope, id) => uploads().complete(scope, id),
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
