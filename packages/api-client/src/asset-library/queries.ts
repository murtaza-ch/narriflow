import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { parseResponse } from "hono/client";
import type { AssetLibraryRoutes } from "@narriflow/api/types/asset-library";
import type { AssetLibraryMediaFilter, AssetLibraryMediaSource } from "@narriflow/validators";
import { type ApiTransport, scopedKey, type WorkspaceScope } from "../core";
import { createRpcClient, type RpcTransport } from "../rpc";

export type { AssetLibraryRoutes };

/** Typed client for the Asset Library routes. Pass a bound transport (`runtime.transport.scoped(scope)`). */
export function createAssetLibraryClient(transport: RpcTransport) {
  return createRpcClient<AssetLibraryRoutes>(transport);
}

export type AssetLibraryClient = ReturnType<typeof createAssetLibraryClient>;

/** What an Asset Library query needs: the shared transport and the identity + Workspace the cache entry belongs to. */
export interface AssetLibraryApi {
  transport: ApiTransport;
  scope: WorkspaceScope;
}

export function assetLibraryClientFor({ transport, scope }: AssetLibraryApi): AssetLibraryClient {
  return createAssetLibraryClient(transport.scoped(scope));
}

/** Resources under `['nf', userId, workspaceId, 'asset-library', …]`. */
export const ASSET_LIBRARY_RESOURCES = {
  summary: "summary",
  media: "media",
  mediaItem: "media-item",
  mediaUsage: "media-usage",
  fontUsage: "font-usage",
} as const;

/** One file of the library: its id and the table it lives in. */
export interface AssetLibraryMediaRef {
  id: string;
  kind: AssetLibraryMediaSource;
}

export interface AssetLibraryMediaListFilters {
  kind?: AssetLibraryMediaFilter;
  /** Page size, at most 48 (the server default). */
  limit?: number;
}

/** Lists and the meter change only through this Workspace's writes, which invalidate them. */
const LIBRARY_STALE_MS = 60_000;

/**
 * Query factories of the Asset Library. Usage is read fresh each time the delete dialog opens. Access URLs expire,
 * so `mediaAccess` and `fontAccess` are plain fetchers, never cached: call one when the URL is needed.
 */
export function assetLibraryQueries(api: AssetLibraryApi) {
  const key = (resource: string, idOrFilters?: unknown) =>
    scopedKey(api.scope, "asset-library", resource, idOrFilters) as unknown[];
  const client = () => assetLibraryClientFor(api)["asset-library"];

  return {
    /** Storage meter, font count, the plan requirement and whether the viewer may manage. */
    summary: () =>
      queryOptions({
        queryKey: key(ASSET_LIBRARY_RESOURCES.summary),
        queryFn: ({ signal }) => parseResponse(client().summary.$get(undefined, { init: { signal } })),
        staleTime: LIBRARY_STALE_MS,
      }),

    /** Newest first, one page per cursor. */
    media: ({ kind = "all", limit }: AssetLibraryMediaListFilters = {}) =>
      infiniteQueryOptions({
        queryKey: key(ASSET_LIBRARY_RESOURCES.media, { kind, limit }),
        initialPageParam: null as string | null,
        queryFn: ({ pageParam, signal }) =>
          parseResponse(
            client().media.$get(
              {
                query: {
                  kind,
                  ...(limit === undefined ? {} : { limit: String(limit) }),
                  ...(pageParam ? { cursor: pageParam } : {}),
                },
              },
              { init: { signal } },
            ),
          ),
        getNextPageParam: (last) => last.nextCursor,
        staleTime: LIBRARY_STALE_MS,
      }),

    /** One live file: after its upload is ready, and for inline pickers. */
    mediaItem: ({ id, kind }: AssetLibraryMediaRef) =>
      queryOptions({
        queryKey: key(ASSET_LIBRARY_RESOURCES.mediaItem, { id, kind }),
        queryFn: ({ signal }) =>
          parseResponse(client().media[":id"].$get({ param: { id }, query: { kind } }, { init: { signal } })),
        staleTime: LIBRARY_STALE_MS,
      }),

    /** Where a file is used, for the delete dialog. */
    mediaUsage: ({ id, kind }: AssetLibraryMediaRef) =>
      queryOptions({
        queryKey: key(ASSET_LIBRARY_RESOURCES.mediaUsage, { id, kind }),
        queryFn: ({ signal }) =>
          parseResponse(client().media[":id"].usage.$get({ param: { id }, query: { kind } }, { init: { signal } })),
        staleTime: 0,
      }),

    /** Where a font is used, by name. */
    fontUsage: (id: string) =>
      queryOptions({
        queryKey: key(ASSET_LIBRARY_RESOURCES.fontUsage, id),
        queryFn: ({ signal }) => parseResponse(client().fonts[":id"].usage.$get({ param: { id } }, { init: { signal } })),
        staleTime: 0,
      }),

    /** A short-lived URL for the whole file; with `download` it saves under the file's title. Not cached. */
    mediaAccess: ({ id, kind, download = false }: AssetLibraryMediaRef & { download?: boolean }) =>
      parseResponse(
        client().media[":id"].access.$get({ param: { id }, query: { kind, ...(download ? { download: "1" as const } : {}) } }),
      ),

    /** A short-lived download URL for a font file. Not cached. */
    fontAccess: (id: string) => parseResponse(client().fonts[":id"].access.$get({ param: { id } })),
  };
}

export type AssetLibraryQueries = ReturnType<typeof assetLibraryQueries>;
