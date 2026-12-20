import { getPrismaClient } from "@narriflow/db/client";
import { createMediaCleanupControl } from "./media-cleanup-control";
import { mediaCleanupObjectRetainUntil } from "./media-cleanup-holds";
import { createMediaCleanupStorage, type MediaCleanupBucket } from "./media-cleanup-storage";
import { deliverExecutionDispatches } from "./execution-dispatch-runtime";
import { readServiceEnvironment } from "./runtime-environment";

/** `bucket` is the Worker's private media binding. */
export function getMediaCleanupControl(bucket: MediaCleanupBucket) {
  const database = getPrismaClient();
  if (!database) throw Error("Media cleanup requires a database scope");
  const settings = readServiceEnvironment();
  return createMediaCleanupControl({ database, register: deliverExecutionDispatches, hold: mediaCleanupObjectRetainUntil,
    storage: createMediaCleanupStorage({ accountId: settings.R2_ACCOUNT_ID ?? "", bucket: settings.R2_BUCKET ?? "",
      accessKeyId: settings.R2_ACCESS_KEY_ID ?? "", secretAccessKey: settings.R2_SECRET_ACCESS_KEY ?? "" }, bucket) });
}
