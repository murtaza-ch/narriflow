import type { AssetUploadComplete } from "@narriflow/validators";
import type { QueryClient } from "@tanstack/query-core";
import { parseResponse, type InferRequestType } from "hono/client";
import { invalidateScoped, type WorkspaceScope } from "../core";
import { invalidateBrand } from "../brand/queries";
import { ASSET_LIBRARY_RESOURCES, type AssetLibraryApi, type AssetLibraryClient, type AssetLibraryMediaRef, assetLibraryClientFor } from "./queries";

type OfferEndpoint = AssetLibraryClient["asset-library"]["uploads"]["$post"];
export type AssetUploadOfferInput = InferRequestType<OfferEndpoint>["json"];

/**
 * After a library file became ready or was deleted: every Asset Library read of the Workspace (summary, every media
 * list, reads by id, usage), and the Brand Kit's own lists of the same uploaded images, videos and audio. With
 * `fonts`, also the brand font list and every brand read that shows fonts.
 */
export async function invalidateAssetLibrary(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  options: { fonts?: boolean } = {},
): Promise<void> {
  await Promise.all([
    invalidateScoped(queryClient, scope, "asset-library"),
    invalidateScoped(queryClient, scope, "brand", "visual-assets"),
    invalidateScoped(queryClient, scope, "brand", "audio-assets"),
    options.fonts ? invalidateBrand(queryClient, scope) : undefined,
  ]);
}

/**
 * Asset Library commands. An offer and a cancel move the reservation, so the meter is read again; a `complete` and a
 * delete invalidate the library. Nothing here retries on its own.
 */
export function assetLibraryMutations(api: AssetLibraryApi & { queryClient: QueryClient }) {
  const client = () => assetLibraryClientFor(api)["asset-library"];
  const { queryClient, scope } = api;
  const rereadSummary = () => invalidateScoped(queryClient, scope, "asset-library", ASSET_LIBRARY_RESOURCES.summary);

  return {
    /** A signed PUT for the file, or the live file that already holds these bytes (`status: "duplicate"`). */
    offerUpload: async (input: AssetUploadOfferInput) => {
      const answer = await parseResponse(client().uploads.$post({ json: input }));
      if (answer.status === "upload") await rereadSummary();
      return answer;
    },

    /** Publishes the file once the PUT finished, with what the browser read from it; idempotent. Answers the
     * library row, as the library list shows it. */
    completeUpload: async (uploadId: string, body: AssetUploadComplete) => {
      const published = await parseResponse(client().uploads[":id"].complete.$post({ param: { id: uploadId }, json: body }));
      await invalidateAssetLibrary(queryClient, scope, { fonts: published.kind === "font" });
      return published;
    },

    /** Gives an unfinished upload's reservation back. Succeeds whether or not the upload exists. */
    cancelUpload: async (uploadId: string) => {
      await client().uploads[":id"].$delete({ param: { id: uploadId } });
      await rereadSummary();
    },

    /** Deletes a file; succeeds when it is already gone. A file in use is refused with `asset_library_asset_in_use`. */
    deleteMedia: async ({ id, kind }: AssetLibraryMediaRef) => {
      await client().media[":id"].$delete({ param: { id }, query: { kind } });
      await invalidateAssetLibrary(queryClient, scope);
    },
  };
}

export type AssetLibraryMutations = ReturnType<typeof assetLibraryMutations>;
