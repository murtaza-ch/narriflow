import { Table, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

export type SimpleColumn = string | { label: string; align?: "end" };

const PHONE = "@media (max-width: 767.98px)";
const TABLE = "@media (min-width: 768px)";

/**
 * A short table inside a panel: no sorting or paging. `children` are its rows.
 * Its first column lines up with the panel's title. On a phone each row becomes
 * a block instead of scrolling sideways: the first column is its title, then one
 * line per column with the name at the left and the value at the right. A
 * column's `align` is for the table form only.
 */
export function SimpleTable({
  label,
  columns,
  empty,
  children,
}: {
  label: string;
  columns: readonly SimpleColumn[];
  empty: string;
  children: ReactNode[];
}) {
  if (children.length === 0) {
    return (
      <Text fontSize="13px" color="fg.muted" px="var(--panel-inset, 0px)" pb="var(--panel-inset, 0px)">
        {empty}
      </Text>
    );
  }
  const entries = columns.map((column) => (typeof column === "string" ? { label: column, align: undefined } : column));
  const cells: Record<string, object> = {};
  entries.forEach((column, index) => {
    const nth = `:nth-of-type(${index + 1})`;
    if (column.align === "end") {
      cells[`& td${nth}, & th${nth}`] = { fontVariantNumeric: "tabular-nums", [TABLE]: { textAlign: "end" } };
    }
    // The column's name travels with each value once the header row is gone.
    if (index > 0) cells[`& td${nth}::before`] = { [PHONE]: { content: JSON.stringify(column.label) } };
  });

  return (
    <Table.ScrollArea tabIndex={0} role="region" aria-label={label}>
      <Table.Root
        size="sm"
        fontSize="13px"
        lineHeight="20px"
        css={{
          "& tr": { background: "transparent" },
          "& th": { height: "36px", paddingBlock: "0", fontSize: "12px", lineHeight: "16px", fontWeight: "400" },
          "& td": { height: "44px", paddingBlock: "8px" },
          "& th, & td": { paddingInline: "12px" },
          "& th:first-of-type, & td:first-of-type": { paddingInlineStart: "var(--panel-inset, 0px)" },
          "& th:last-of-type, & td:last-of-type": { paddingInlineEnd: "var(--panel-inset, 0px)" },
          "& tbody tr:last-of-type td": { borderBottomWidth: "0" },
          ...cells,
          [PHONE]: {
            display: "block",
            "& thead": { display: "none" },
            "& tbody": { display: "block" },
            "& tbody tr": {
              display: "flex",
              flexDirection: "column",
              paddingBlock: "10px",
              paddingInline: "var(--panel-inset, 0px)",
              borderBottomWidth: "1px",
              borderColor: "var(--chakra-colors-border-subtle)",
            },
            "& tbody tr:last-of-type": { borderBottomWidth: "0" },
            // The name is the first grid column; each thing in the cell stacks in the second.
            "& tbody td": {
              display: "grid",
              gridTemplateColumns: "auto minmax(0, 1fr)",
              columnGap: "12px",
              alignItems: "baseline",
              justifyItems: "end",
              width: "auto",
              maxWidth: "none",
              height: "auto",
              minWidth: "0",
              lineHeight: "18px",
              padding: "0 !important",
              border: "0",
              textAlign: "end",
              whiteSpace: "normal",
              overflowWrap: "anywhere",
            },
            "& tbody td > *": { gridColumn: "2", minWidth: "0", maxWidth: "100%" },
            "& tbody td:first-of-type": {
              display: "block",
              justifyItems: "normal",
              marginBottom: "2px",
              lineHeight: "20px",
              textAlign: "start",
              fontWeight: "500",
            },
            "& tbody td::before": {
              justifySelf: "start",
              // A mono value must not make its column's name mono.
              fontFamily: "var(--chakra-fonts-body)",
              fontSize: "12px",
              lineHeight: "16px",
              whiteSpace: "nowrap",
              color: "var(--chakra-colors-fg-muted)",
            },
          },
        }}
      >
        <Table.Header>
          <Table.Row>
            {entries.map((column) => (
              <Table.ColumnHeader key={column.label} whiteSpace="nowrap">
                {column.label}
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>{children}</Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
