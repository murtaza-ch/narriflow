import { Center, Table, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type ReactNode, useState } from "react";
import { ErrorState } from "./error-state";
import { Panel } from "./panel";

/** The same numbers as the chart, for anyone who cannot read the picture. */
export interface ChartTable {
  columns: readonly string[];
  rows: readonly (readonly (string | number)[])[];
}

export function ChartCard({
  title,
  description,
  table,
  loading = false,
  error,
  onRetry,
  children,
}: {
  title: string;
  description?: ReactNode;
  table: ChartTable;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** The chart itself. */
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const ready = !loading && !error && table.rows.length > 0;

  return (
    <Panel
      title={title}
      description={description}
      actions={
        ready ? (
          <Button size="xs" variant="ghost" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
            {asTable ? "Show chart" : "Show table"}
          </Button>
        ) : null
      }
    >
      {loading ? (
        <Bone h="56" w="full" />
      ) : error ? (
        <ErrorState error={error} onRetry={onRetry} />
      ) : table.rows.length === 0 ? (
        <Center h="56">
          <Text fontSize="13px" color="fg.muted">
            No data for this period.
          </Text>
        </Center>
      ) : asTable ? (
        <Table.ScrollArea maxH="56" tabIndex={0} role="region" aria-label={`${title} table`}>
          <Table.Root size="sm" stickyHeader>
            <Table.Header>
              <Table.Row bg="bg.panel">
                {table.columns.map((column, index) => (
                  <Table.ColumnHeader key={column} textAlign={index === 0 ? "start" : "end"}>
                    {column}
                  </Table.ColumnHeader>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {table.rows.map((row) => (
                <Table.Row key={String(row[0])} bg="transparent">
                  {row.map((cell, index) => (
                    <Table.Cell key={table.columns[index]} py="1.5" textAlign={index === 0 ? "start" : "end"} fontVariantNumeric="tabular-nums">
                      {cell}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Root>
        </Table.ScrollArea>
      ) : (
        children
      )}
    </Panel>
  );
}
