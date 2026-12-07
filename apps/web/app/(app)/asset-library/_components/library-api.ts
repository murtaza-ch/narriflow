/**
 * The page's reads and commands, all through `@narriflow/api-client`. Tests mount the page with a fake transport,
 * so every request below is the real one.
 */
import type { ApiTransport, WorkspaceScope } from "@narriflow/api-client";
import {
  type AssetLibraryMediaRef,
  assetLibraryMutations,
  assetLibraryQueries,
  invalidateAssetLibrary,
} from "@narriflow/api-client/asset-library";
import { brandMutations, brandQueries } from "@narriflow/api-client/brand";
import type { AssetLibraryMediaFilter, AssetLibraryMediaRow } from "@narriflow/validators";
import type { QueryClient } from "@tanstack/react-query";
import type { LibraryFontRow } from "@/lib/asset-upload/upload-engine";

export interface LibraryApi {
  transport: ApiTransport;
  scope: WorkspaceScope;
  queryClient: QueryClient;
}

export type MediaRow = AssetLibraryMediaRow;
export type FontRow = LibraryFontRow;
export type MediaTab = AssetLibraryMediaFilter;

export const MEDIA_TABS: readonly { value: MediaTab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
  { value: "audio", label: "Audio" },
];

/** The URL names the tab in the plural ("?tab=images"); the API filter is singular. */
const TAB_PARAM: Readonly<Record<MediaTab, string | null>> = { all: null, image: "images", video: "videos", audio: "audio" };

export function tabFromParam(value: string | null | undefined): MediaTab {
  const match = (Object.entries(TAB_PARAM) as [MediaTab, string | null][]).find(([, param]) => param !== null && param === value);
  return match ? match[0] : "all";
}

export function tabParam(tab: MediaTab): string | null {
  return TAB_PARAM[tab];
}

export function rowInTab(row: Pick<MediaRow, "kind">, tab: MediaTab): boolean {
  return tab === "all" || row.kind === tab;
}

/** The table a row lives in, which every read by id names. */
export function mediaRef(row: Pick<MediaRow, "id" | "kind">): AssetLibraryMediaRef {
  return { id: row.id, kind: row.kind === "audio" ? "audio" : "visual" };
}

/** Where a file is used (`GET …/media/:id/usage`, or the details of a 409 `asset_library_asset_in_use`). */
export interface MediaUsageView {
  clips: { clipId: string; projectId: string; title: string }[];
  moreClips: number;
  sceneTemplates: { id: string; name: string; brandKitId: string }[];
  brandKits: { id: string; name: string }[];
  exporting: boolean;
}

/** Where a font is used (`GET …/fonts/:id/usage`). */
export interface FontUsageView {
  brandKits: { id: string; name: string }[];
  sceneTemplates: { id: string; name: string; brandKitId: string }[];
  /** `brandKitId` is null for a look that belongs to no kit. */
  brandTemplates: { id: string; name: string; brandKitId: string | null }[];
}

export const PAGE_SIZE = 48;

export function libraryCalls(api: LibraryApi) {
  const queries = assetLibraryQueries(api);
  const mutations = assetLibraryMutations(api);
  const brand = brandQueries(api);
  return {
    summary: () => queries.summary(),
    media: (tab: MediaTab) => queries.media({ kind: tab, limit: PAGE_SIZE }),
    fonts: () => brand.fonts(),
    /** One file by id: checks a pinned file that is not on a loaded page. */
    mediaItem: (row: MediaRow) => queries.mediaItem(mediaRef(row)),
    mediaUsage: (row: MediaRow) => queries.mediaUsage(mediaRef(row)),
    fontUsage: (id: string) => queries.fontUsage(id),
    mediaDownload: (row: MediaRow) => queries.mediaAccess({ ...mediaRef(row), download: true }),
    fontAccess: (id: string) => queries.fontAccess(id),
    deleteMedia: (row: MediaRow) => mutations.deleteMedia(mediaRef(row)),
    /** Deletes a font; brand kits that use it fall back to the default font. */
    deleteFont: async (id: string) => {
      await brandMutations(api).deleteFont(id, {}, api.queryClient);
    },
    refreshFonts: () => invalidateAssetLibrary(api.queryClient, api.scope, { fonts: true }),
  };
}

export type LibraryCalls = ReturnType<typeof libraryCalls>;

/** Starts a browser download of a signed URL; the URL names the file and asks to save it. */
export function startDownload(url: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
