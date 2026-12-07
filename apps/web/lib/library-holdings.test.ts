import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { readLibraryHoldings } from "./library-holdings";

describe("readLibraryHoldings", () => {
  test("reads the server even when a fresh summary is cached", async () => {
    const queryClient = new QueryClient();
    let fonts = 3;
    let reads = 0;
    // The summary factory's own freshness window: a cached read would normally be reused for a minute.
    const summary = {
      queryKey: ["asset-library", "summary", "w1"] as const,
      queryFn: async () => {
        reads += 1;
        return { storage: { usedBytes: 10 }, fonts: { used: fonts } };
      },
      staleTime: 60_000,
    };
    await queryClient.fetchQuery(summary);
    expect(reads).toBe(1);
    // Another tab adds a fourth font.
    fonts = 4;
    expect(await readLibraryHoldings(queryClient, summary)).toEqual({ usedBytes: 10, fonts: 4 });
    expect(reads).toBe(2);
  });
});
