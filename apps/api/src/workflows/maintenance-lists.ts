import type { MaintenancePhaseHandler, MaintenancePosition } from "@narriflow/services/execution-maintenance";

/** One maintenance phase over two lists that share its cursor. Each list must be ordered by (at, id) and must drop a row
 * once it is processed. Both lists get part of every page, and the page hands on the earlier of their two positions: no
 * unprocessed row lies before it, and the rows of the other list it passes again are already gone. */
export function maintainBothLists(first: MaintenancePhaseHandler, second: MaintenancePhaseHandler): MaintenancePhaseHandler {
  return async (tx, page) => {
    // Each list needs room for at least one row, or the shared cursor could not move past the other's.
    if (page.limit < 2) throw new Error("maintenance_page_invalid");
    const one = await first(tx, { ...page, limit: Math.floor(page.limit / 2) });
    const two = await second(tx, { ...page, limit: page.limit - one.processed });
    return {
      processed: one.processed + two.processed,
      next: earlier(one.next, two.next),
      dispatchIds: [...(one.dispatchIds ?? []), ...(two.dispatchIds ?? [])],
    };
  };
}

function earlier(a: MaintenancePosition | null, b: MaintenancePosition | null) {
  if (!a || !b) return a ?? b;
  const order = a.at.getTime() - b.at.getTime();
  return order < 0 || (order === 0 && a.id < b.id) ? a : b;
}
