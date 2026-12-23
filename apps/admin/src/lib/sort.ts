import { type AdminSort, type AdminSortDirection, parseAdminSort } from "@narriflow/validators/admin/list";

/** A header click: flip the sorted column, or take up a new one. */
export function toggleSort(
  current: AdminSort | undefined,
  field: string,
  first: AdminSortDirection = "desc",
): AdminSort {
  const active = current ? parseAdminSort(current) : null;
  if (active?.field !== field) return `${field}:${first}`;
  return `${field}:${active.direction === "asc" ? "desc" : "asc"}`;
}
