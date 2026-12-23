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
  /** `end` for quantities: the header aligns with the digits. */
  align?: "end";
  /** A fixed width, such as `160px`. Longer content is cut with an ellipsis. */
  width?: string;
  /** Off until someone turns it on in the Columns menu. */
  hidden?: boolean;
  /**
   * Where the column goes in a phone row. The first column is the identity and
   * the `actions` column the row menu; other columns are left out unless named.
   * Name one `status` and at most two `detail`.
   */
  mobile?: "status" | "detail";
  /** Words before a `detail` value on a phone, for a value that needs them. */
  mobileLabel?: string;
  /** The cell holds two lines; loading rows take that height. */
  lines?: 2;
}

/** A column with this id holds the row menu or buttons, pinned to the right. */
export const ACTIONS_COLUMN = "actions";

/** Sorting, filtering and paging are the server's; the table only shows columns. */
export const resourceFeatures = tableFeatures({
  columnVisibilityFeature,
  columnMeta: {} as ResourceColumnMeta,
});

export type ResourceColumn<Row extends RowData> = ColumnDef<typeof resourceFeatures, Row, any>;

/**
 * The first column names the record: it becomes the row's link and cannot be
 * hidden, so it must not contain buttons or links of its own. Two lines of
 * identity are an `Identity`.
 *
 *   const column = createResourceColumns<Workspace>();
 *   const columns = column.columns([
 *     column.accessor("name", { header: "Name", meta: { sortField: "name", sortFirst: "asc" } }),
 *   ]);
 */
export function createResourceColumns<Row extends RowData>() {
  return createColumnHelper<typeof resourceFeatures, Row>();
}
