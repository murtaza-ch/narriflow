import type { AdminSortDirection } from "@narriflow/validators/admin/list";
import {
  type ColumnDef,
  columnVisibilityFeature,
  createColumnHelper,
  type RowData,
  tableFeatures,
} from "@tanstack/react-table";

export interface ResourceColumnMeta {
  /** Name in the column menu when the header is not plain text. */
  label?: string;
  /** The server sort field behind this column. No field, no sort button. */
  sortField?: string;
  /** Direction of the first click. Text reads best ascending. */
  sortFirst?: AdminSortDirection;
  align?: "end";
}

/** Sorting, filtering and paging are the server's; the table only shows columns. */
export const resourceFeatures = tableFeatures({
  columnVisibilityFeature,
  columnMeta: {} as ResourceColumnMeta,
});

export type ResourceColumn<Row extends RowData> = ColumnDef<typeof resourceFeatures, Row, any>;

/**
 * The first column names the record: it becomes the row's link and cannot be
 * hidden, so it must not contain buttons or links of its own.
 *
 *   const column = createResourceColumns<Workspace>();
 *   const columns = column.columns([
 *     column.accessor("name", { header: "Name", meta: { sortField: "name", sortFirst: "asc" } }),
 *   ]);
 */
export function createResourceColumns<Row extends RowData>() {
  return createColumnHelper<typeof resourceFeatures, Row>();
}
