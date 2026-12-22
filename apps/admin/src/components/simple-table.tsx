import { Table, Text } from "@chakra-ui/react";
import type { ReactNode } from "react";

/** A short table inside a panel: no sorting or paging. `children` are its rows. */
export function SimpleTable({
  label,
  columns,
  empty,
  children,
}: {
  label: string;
  columns: string[];
  empty: string;
  children: ReactNode[];
}) {
  if (children.length === 0) {
    return (
      <Text fontSize="13px" color="fg.muted">
        {empty}
      </Text>
    );
  }
  return (
    <Table.ScrollArea tabIndex={0} role="region" aria-label={label}>
      <Table.Root size="sm" fontSize="13px">
        <Table.Header>
          <Table.Row>
            {columns.map((column) => (
              <Table.ColumnHeader key={column} whiteSpace="nowrap">
                {column}
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>{children}</Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
