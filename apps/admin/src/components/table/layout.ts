import { ACTIONS_COLUMN, type ResourceColumnMeta } from "./columns";

export type PhoneSlot = "identity" | "status" | "detail" | "actions";

const MAX_DETAILS = 2;

/**
 * Where each visible cell of one row goes on a phone; a column without a slot is
 * left out. `empty` cells give their `detail` place to the next one.
 */
export function phoneSlots(
  cells: readonly { id: string; meta?: ResourceColumnMeta; empty?: boolean }[],
): Map<string, PhoneSlot> {
  const slots = new Map<string, PhoneSlot>();
  let details = 0;
  cells.forEach((cell, index) => {
    if (index === 0) slots.set(cell.id, "identity");
    else if (cell.id === ACTIONS_COLUMN) slots.set(cell.id, "actions");
    else if (cell.meta?.mobile === "status") slots.set(cell.id, "status");
    else if (cell.meta?.mobile === "detail" && !cell.empty && details < MAX_DETAILS) {
      details += 1;
      slots.set(cell.id, "detail");
    }
  });
  return slots;
}

/** "51–100 shown". Without a known start it only counts what is on screen. */
export function shownRange(offset: number | undefined, count: number): string {
  if (offset === undefined || count === 0) return `${count} shown`;
  return `${offset + 1}–${offset + count} shown`;
}

/** Hidden columns come from `meta.hidden`, until the person chooses otherwise. */
export function columnVisibility(
  columns: readonly { id?: string; accessorKey?: unknown; meta?: ResourceColumnMeta }[],
  chosen: Record<string, boolean>,
): Record<string, boolean> {
  const hidden = columns
    .filter((column) => column.meta?.hidden)
    .map((column) => [column.id ?? String(column.accessorKey), false] as const);
  return { ...Object.fromEntries(hidden), ...chosen };
}
