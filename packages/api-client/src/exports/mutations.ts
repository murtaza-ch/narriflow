import type { QueryClient } from "@tanstack/query-core";
import type {
  CreateClipExportInput,
  CreateExportBundleInput,
  EditorPackageDownload,
  EditorPackageView,
  ExportBundleDownloadGrant,
  ExportDownloadGrant,
} from "@narriflow/validators/api/exports";
import { IDEMPOTENCY_KEY_HEADER, invalidateScoped, scopedKey, type WorkspaceScope } from "../core";
import { invalidateProject } from "../projects";
import { invalidateWorkspaceUsage } from "../workspace/queries";
import type { ExportsClient } from "./index";
import { EXPORT_RESOURCES } from "./queries";

const withKey = (idempotencyKey: string) => ({ headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } });

/**
 * Export commands. Retryable acceptance takes the intent's Idempotency-Key
 * (`runtime.createIntent()`); a lost response replays the accepted work. The
 * grant reads return short-lived URLs: call them from the click that uses
 * them and navigate at once, never store the result.
 */
export const exportCommands = {
  /** A Download Grant for a Workspace export's file (the first finished variant unless `variantId`). Navigate to `downloadUrl` without credentials. */
  workspaceDownloadGrant(
    client: ExportsClient,
    exportId: string,
    variantId?: string,
    signal?: AbortSignal,
  ): Promise<ExportDownloadGrant> {
    return client.workspace.exports[":exportId"].download
      .$get({ param: { exportId }, query: variantId ? { variant: variantId } : {} }, signal ? { init: { signal } } : undefined)
      .then((response) => response.json());
  },

  /** A Download Grant for a finished export bundle (valid for about a minute). */
  bundleDownloadGrant(
    client: ExportsClient,
    projectId: string,
    bundleId: string,
    signal?: AbortSignal,
  ): Promise<ExportBundleDownloadGrant> {
    return client.projects[":id"]["export-bundles"][":bundleId"].download
      .$get({ param: { id: projectId, bundleId } }, signal ? { init: { signal } } : undefined)
      .then((response) => response.json());
  },

  /** Starts the Editor Package of one format, or returns the live one. `variantId` may be left out when the export has one format. */
  createEditorPackage(
    client: ExportsClient,
    projectId: string,
    clipId: string,
    exportId: string,
    variantId?: string,
  ): Promise<EditorPackageView> {
    return client.projects[":id"].clips[":clipId"].exports[":exportId"]["editor-package"]
      .$post({ param: { id: projectId, clipId, exportId }, json: { variantId } })
      .then(async (response) => (await response.json()).package);
  },

  /** A Download Grant for a ready Editor Package. It never works past the package's own expiry. */
  editorPackageDownload(
    client: ExportsClient,
    projectId: string,
    clipId: string,
    exportId: string,
    variantId?: string,
  ): Promise<EditorPackageDownload> {
    return client.projects[":id"].clips[":clipId"].exports[":exportId"]["editor-package"].download
      .$post({ param: { id: projectId, clipId, exportId }, json: { variantId } })
      .then((response) => response.json());
  },

  /** Requeues the failed variants of a Workspace export (the Exports list). */
  retryWorkspaceExport(client: ExportsClient, exportId: string) {
    return client.workspace.exports[":exportId"].retry
      .$post({ param: { exportId } })
      .then((response) => response.json());
  },

  /**
   * Permanent. Treat a 404 `export_not_found` as success: the export is already gone. Refused with
   * `export_has_publication_history`, `export_has_open_proposal`, `export_delete_in_progress` or `export_delete_busy`.
   */
  remove(client: ExportsClient, exportId: string) {
    return client.workspace.exports[":exportId"].$delete({ param: { exportId } }).then((response) => response.json());
  },

  /** Requeues the failed variants of one export (the delivery page). */
  retry(client: ExportsClient, projectId: string, clipId: string, exportId: string) {
    return client.projects[":id"].clips[":clipId"].exports[":exportId"].retry
      .$post({ param: { id: projectId, clipId, exportId } })
      .then((response) => response.json());
  },

  /** Starts an export. Pass the intent's key; a replay returns the accepted export. */
  create(
    client: ExportsClient,
    projectId: string,
    clipId: string,
    input: CreateClipExportInput,
    idempotencyKey: string,
  ) {
    return client.projects[":id"].clips[":clipId"].exports
      .$post({ param: { id: projectId, clipId }, json: input }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  /** A private share link for an export; `expiresInDays` is 1, 7, 30 or null (never). */
  createShareLink(
    client: ExportsClient,
    projectId: string,
    clipId: string,
    exportId: string,
    expiresInDays: 1 | 7 | 30 | null = 7,
  ) {
    return client.projects[":id"].clips[":clipId"].exports[":exportId"]["share-links"]
      .$post({ param: { id: projectId, clipId, exportId }, json: { expiresInDays } })
      .then((response) => response.json());
  },

  revokeShareLinks(client: ExportsClient, projectId: string, clipId: string, exportId: string) {
    return client.projects[":id"].clips[":clipId"].exports[":exportId"]["share-links"]
      .$delete({ param: { id: projectId, clipId, exportId } })
      .then((response) => response.json());
  },

  previewBundle(client: ExportsClient, projectId: string, input: CreateExportBundleInput) {
    return client.projects[":id"]["export-bundles"].preview
      .$post({ param: { id: projectId }, json: input })
      .then((response) => response.json());
  },

  createBundle(client: ExportsClient, projectId: string, input: CreateExportBundleInput, idempotencyKey: string) {
    return client.projects[":id"]["export-bundles"]
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  retryBundle(client: ExportsClient, projectId: string, bundleId: string, idempotencyKey: string) {
    return client.projects[":id"]["export-bundles"][":bundleId"].retry
      .$post({ param: { id: projectId, bundleId } }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  retryBundleOperation(client: ExportsClient, projectId: string, operationId: string, idempotencyKey: string) {
    return client.projects[":id"]["campaign-operations"][":operationId"]["retry-export-bundle"]
      .$post({ param: { id: projectId, operationId } }, withKey(idempotencyKey))
      .then((response) => response.json());
  },
};

/** Mutations never retry on their own; spread into `useMutation` options. */
export const exportMutationOptions = { retry: false } as const;

/**
 * After an export was deleted (or found already gone): every read that listed it. Its own read is
 * left alone, so its page does not turn into a 404 before it has navigated away.
 */
export async function invalidateAfterExportDeleted(queryClient: QueryClient, scope: WorkspaceScope, projectId: string, exportId: string) {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: scopedKey(scope, "exports") as unknown[],
      predicate: (query) => !JSON.stringify(query.queryKey).includes(exportId),
    }),
    invalidateProject(queryClient, scope, projectId),
  ]);
}

/** The Exports page lists changed (a retry was accepted): lists and card progress. */
export function invalidateWorkspaceExports(queryClient: QueryClient, scope: WorkspaceScope) {
  return invalidateScoped(queryClient, scope, "exports", EXPORT_RESOURCES.workspaceList);
}

/**
 * An export, share link or bundle changed on a Project: the export reads,
 * the Workspace Exports list, the Project's screen and, because starting or
 * retrying renders spends credits, Workspace usage. Call on confirmed
 * acceptance only.
 */
export async function invalidateAfterExportChange(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all([
    invalidateScoped(queryClient, scope, "exports"),
    invalidateProject(queryClient, scope, projectId),
    invalidateWorkspaceUsage(queryClient, scope),
  ]);
}
