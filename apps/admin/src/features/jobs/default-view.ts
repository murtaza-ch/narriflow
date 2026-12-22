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
