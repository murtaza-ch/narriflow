import { describe, expect, test } from "bun:test";
import { assertMaintenanceNext, type MaintenancePhaseHandler, type MaintenancePosition } from "@narriflow/services/execution-maintenance";
import { maintainBothLists } from "./maintenance-lists";

const cutoff = new Date("2026-12-23T00:00:00.000Z");
type Row = { at: Date; id: string };
const row = (minutesAgo: number, n: number): Row => ({ at: new Date(cutoff.getTime() - minutesAgo * 60_000), id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
const after = (a: Row, b: MaintenancePosition) => +a.at > +b.at || (+a.at === +b.at && a.id > b.id);

/** A list as the real pages read it: ordered, past the cursor, and without the rows already done. */
function list(rows: Row[], name: string) {
  const done: string[] = [];
  const handler: MaintenancePhaseHandler = async (_tx, page) => {
    const due = rows.filter((item) => !done.includes(item.id) && item.at <= page.cutoff && (!page.after || after(item, page.after)))
      .sort((a, b) => +a.at - +b.at || a.id.localeCompare(b.id));
    const selected = due.slice(0, page.limit), last = selected.at(-1);
    done.push(...selected.map((item) => item.id));
    return { processed: selected.length, next: due.length > page.limit && last ? { ...last } : null, dispatchIds: selected.length ? [`${name}-${done.length}`] : [] };
  };
  return { handler, done };
}

/** Runs the phase to its end under the checks the maintenance service makes of every page. */
async function sweep(first: Row[], second: Row[], limit: number) {
  const one = list(first, "first"), two = list(second, "second");
  const phase = maintainBothLists(one.handler, two.handler);
  let position: MaintenancePosition | null = null, pages = 0;
  const dispatchIds: string[] = [];
  do {
    const result = await phase({} as never, { deploymentEpoch: 1, cutoff, after: position, limit });
    expect(result.processed).toBeLessThanOrEqual(limit);
    if (result.processed === 0) expect(result).toEqual({ processed: 0, next: null, dispatchIds: [] });
    if (result.next) assertMaintenanceNext(result.next, position, cutoff);
    dispatchIds.push(...(result.dispatchIds ?? []));
    position = result.next;
    pages += 1;
    expect(pages).toBeLessThan(100);
  } while (position);
  expect([...one.done].sort()).toEqual(first.map((item) => item.id).sort());
  expect([...two.done].sort()).toEqual(second.map((item) => item.id).sort());
  return { pages, dispatchIds };
}
const many = (count: number, minutesAgo: (index: number) => number, offset: number) => Array.from({ length: count }, (_, index) => row(minutesAgo(index), offset + index));

describe("one phase over two lists", () => {
  test.each([
    ["the first list is all older", (i: number) => 1000 - i, (i: number) => 500 - i],
    ["the second list is all older", (i: number) => 500 - i, (i: number) => 1000 - i],
    ["the lists are interleaved", (i: number) => 1000 - i * 2, (i: number) => 999 - i * 2],
    ["every row shares one instant", () => 10, () => 10],
  ])("finishes both when each is longer than a page: %s", async (_name, first, second) => {
    for (const limit of [2, 3, 32]) await sweep(many(75, first, 1), many(90, second, 1000), limit);
  });

  test("finishes when only one list has rows, or neither", async () => {
    await sweep(many(75, (i) => 1000 - i, 1), [], 32);
    await sweep([], many(75, (i) => 1000 - i, 1), 32);
    expect((await sweep([], [], 32)).pages).toBe(1);
  });

  test("a short first list leaves its room to the second, and both lists' wakes are kept", async () => {
    expect(await sweep(many(2, (i) => 9 - i, 1), many(30, (i) => 900 - i, 1000), 32)).toEqual({ pages: 1, dispatchIds: ["first-2", "second-30"] });
  });

  test("a page too small for both lists is refused instead of skipping one", async () => {
    await expect(sweep([row(2, 1)], [row(1, 2)], 1)).rejects.toThrow("maintenance_page_invalid");
  });
});
