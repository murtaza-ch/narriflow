"use client";

import { useInfiniteQuery, useQueries } from "@tanstack/react-query";
import { useState } from "react";
import type { AssetLibraryMediaRow, AudioAssetKindInput } from "@narriflow/validators";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { type BrandData, useBrandApi } from "./brand-api";

const PAGE_SIZE = 30;
/** Typing asks for the library once it pauses, not once per key (the Studio's audio search waits the same). */
export const AUDIO_SEARCH_DEBOUNCE_MS = 250;

export type AudioLibraryRow = BrandData<"audioAssets">["assets"][number];

/**
 * The curated Music/SFX library one page at a time (`nextOffset` continues it).
 * The Workspace's own audio lives in the Asset Library and is read with
 * `useOwnAudio`, so the query asks for curated rows only (a Load more never pages through uploads). The pages are ordinary cached
 * reads, so reopening the picker shows the last results while it refreshes.
 * `search` is read once typing pauses; `query` is the search the results are for.
 */
export function useAudioLibrary(kind: AudioAssetKindInput, search: string) {
  const { queries } = useBrandApi();
  const trimmed = useDebouncedValue(search.trim(), AUDIO_SEARCH_DEBOUNCE_MS);
  // The page count belongs to one filter; a new kind or search starts again at the first page.
  const [paging, setPaging] = useState({ filter: "", pages: 1 });
  const filter = `${kind}\u0000${trimmed}`;
  const pages = paging.filter === filter ? paging.pages : 1;

  const results = useQueries({
    queries: Array.from({ length: pages }, (_, index) =>
      queries.audioAssets({ kind, limit: PAGE_SIZE, offset: index * PAGE_SIZE, scope: "curated", ...(trimmed ? { search: trimmed } : {}) }),
    ),
  });
  const last = results[results.length - 1];
  const first = results[0];
  const nextOffset = last?.data?.nextOffset ?? null;
  const assets = results.flatMap((result) => result.data?.assets ?? []);
  return {
    query: trimmed,
    assets,
    loading: first?.isPending ?? true,
    error: first?.isError && !first.data ? "Couldn't load the audio library." : null,
    retry: () => void first?.refetch(),
    hasMore: nextOffset !== null,
    loadingMore: pages > 1 && (last?.isPending ?? false),
    loadMore: () => {
      if (nextOffset !== null) setPaging({ filter, pages: pages + 1 });
    },
  };
}

/** One page of the Workspace's own audio. */
const OWN_AUDIO_PAGE = 48;

/**
 * The Workspace's own audio from the Asset Library (`kind=audio`), newest first, one page at a time. `query` (the
 * debounced search) narrows the loaded rows by title only, so a match may sit on a page not loaded yet: `hasMore`
 * holds whatever the search finds. A Workspace whose plan lost uploads still lists what it kept.
 */
export function useOwnAudio(query: string) {
  const { library } = useBrandApi();
  const list = useInfiniteQuery(library.media({ kind: "audio", limit: OWN_AUDIO_PAGE }));
  const rows: AssetLibraryMediaRow[] = list.data?.pages.flatMap((page) => page.items) ?? [];
  const needle = query.toLowerCase();
  return {
    assets: needle ? rows.filter((row) => row.title.toLowerCase().includes(needle)) : rows,
    loading: list.isPending,
    error: list.isError && !list.data ? "Couldn't load your audio." : null,
    retry: () => void list.refetch(),
    hasMore: list.hasNextPage,
    loadingMore: list.isFetchingNextPage,
    /** A failed later page; Load more tries it again. */
    loadMoreError: list.isFetchNextPageError ? "Couldn't load more of your audio." : null,
    loadMore: () => void list.fetchNextPage(),
  };
}
