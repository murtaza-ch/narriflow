/**
 * The Jobs page opens on what failed. That holds only while the URL says
 * nothing: any filter wins, and `show=all` records that someone chose All.
 */
export const SHOW_ALL = { key: "show", value: "all" } as const;

export function defaultStatus(
  raw: Record<string, unknown>,
  filtered: boolean,
  failures: number,
  failed: readonly string[],
): readonly string[] | null {
  if (filtered || raw[SHOW_ALL.key] === SHOW_ALL.value || failures === 0) return null;
  return failed;
}
