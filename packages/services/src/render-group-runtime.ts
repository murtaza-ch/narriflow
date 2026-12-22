import { getPrismaClient } from "@narriflow/db/client";
import { getClipPreparationService, getPrivateJsonStorage } from "./clip-preparation-runtime";
import { deliverExecutionDispatches } from "./execution-dispatch-runtime";
import { maxAdmittedRenderGroups } from "./render-capacity";
import { RenderGroupExecutionService } from "./render-group-execution";
import { createRenderInputSnapshot, type RenderInputSnapshotDependencies } from "./render-input-snapshot";
import { readServiceEnvironment } from "./runtime-environment";

/** Resolve fresh scope-bound ports. Neither the database nor a capsule crosses a wait. */
export async function getRenderGroupExecutionService(object: RenderInputSnapshotDependencies["object"], readArtifactJson: RenderInputSnapshotDependencies["readArtifactJson"]) {
  const database = getPrismaClient();
  if (!database) throw new Error("Render execution requires a database scope");
  const settings = readServiceEnvironment(), toolchainFingerprint = settings.MEDIA_RENDER_TOOLCHAIN_FINGERPRINT;
  if (!toolchainFingerprint || !/^[a-f0-9]{64}$/.test(toolchainFingerprint)) throw new Error("render_configuration_invalid");
  return new RenderGroupExecutionService(database, { toolchainFingerprint, maxAdmittedGroups: maxAdmittedRenderGroups(settings),
    preparation: await getClipPreparationService(), inputStorage: getPrivateJsonStorage(), register: deliverExecutionDispatches,
    snapshot: createRenderInputSnapshot(database, { object, readArtifactJson }),
  });
}
