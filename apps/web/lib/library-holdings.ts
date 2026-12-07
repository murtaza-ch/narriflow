import type { FetchQueryOptions, QueryClient, QueryKey } from "@tanstack/react-query";
import type { LibraryHoldings } from "./billing-plan-change";

interface LibrarySummaryShape {
  storage: { usedBytes: number };
  fonts: { used: number };
}

/**
 * What the Asset Library holds now, for a plan change review. Always read from the server (`staleTime: 0`): a cached
 * summary can predate a font or file added in another tab, and the downgrade warning must not miss it.
 */
export async function readLibraryHoldings<TData extends LibrarySummaryShape, TError, TKey extends QueryKey>(
  queryClient: QueryClient,
  summary: FetchQueryOptions<TData, TError, TData, TKey>,
): Promise<LibraryHoldings> {
  const current = await queryClient.fetchQuery({ ...summary, staleTime: 0 });
  return { usedBytes: current.storage.usedBytes, fonts: current.fonts.used };
}
