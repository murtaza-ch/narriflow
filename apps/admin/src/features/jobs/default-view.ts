import { isListFiltered } from "../../lib/list-search";

/**
 * The Jobs page opens on what failed. That holds only while the URL says
 * nothing: any filter wins, `show=all` records that someone chose All, and a
 * page further on belongs to the list it was turned in.
 */
export const SHOW_ALL = { key: "show", value: "all" } as const;

export function defaultStatus(
  raw: Record<string, unknown>,
  filtered: boolean,
  failures: number,
  failed: readonly string[],
): readonly string[] | null {
  if (filtered || raw[SHOW_ALL.key] === SHOW_ALL.value || raw.cursor !== undefined || failures === 0) return null;
  return failed;
}

/** A list with nothing to filter by says so in the URL, or it would open on Failed again. */
export const showAllBeside = (list: Record<string, unknown>) => ({
  [SHOW_ALL.key]: isListFiltered(list) ? undefined : SHOW_ALL.value,
});

/**
 * The change to write for `patch`, made in the list `shown`. A new search looks
 * through every status and not only the Failed view it was typed in; any other
 * status was picked and stays.
 */
export function searchEveryStatus(
  shown: Record<string, unknown>,
  patch: Record<string, unknown>,
  failed: readonly string[],
): Record<string, unknown> {
  const { status } = shown;
  const startsSearch = Boolean(patch.q) && !shown.q;
  const onFailed = Array.isArray(status) && [...status].sort().join() === [...failed].sort().join();
  return { status: startsSearch && onFailed ? undefined : status, ...patch };
}
