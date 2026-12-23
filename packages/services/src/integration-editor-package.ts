import { userErrorMessage, type EditorPackageDownload, type EditorPackageView } from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import { ClipExportError, clipExportService } from "./clip-export.service";
import { locateExport } from "./integration-commands";

/** The Editor Package commands that MCP tools and REST endpoints share. */

/** Starts the package of one finished format, or returns the live one. It takes no Operation Receipt: a format has one
 * package, so a repeat is safe, and a stored answer would still name a package that has since expired. */
export async function createEditorPackage(actor: ActorScope, input: { exportId: string; variantId?: string }): Promise<EditorPackageView> {
  return clipExportService.createEditorPackage(actor, { ...await locateExport(actor, input.exportId), variantId: input.variantId });
}

/** The live packages of an export, or the one of `variantId`, each with a fresh link once it is ready.
 * A package that expired or was never made is a refusal, not an empty list. */
export async function readEditorPackages(actor: ActorScope, input: { exportId: string; variantId?: string }, options: { credentialKind: string }) {
  const packages = (await clipExportService.getEditorPackages(actor, input.exportId)).filter((view) => !input.variantId || view.variantId === input.variantId);
  if (packages.length === 0) throw new ClipExportError("editor_package_expired", userErrorMessage("editor_package_expired")!);
  return {
    exportId: input.exportId,
    packages: await Promise.all(packages.map(async (view): Promise<EditorPackageView & { download: EditorPackageDownload | null }> => ({
      ...view,
      download: view.status === "ready" ? await clipExportService.issueEditorPackageGrant(actor, input.exportId, view.variantId, options) : null,
    }))),
  };
}
